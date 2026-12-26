-- The public worker reads only source_refs. Registration, superseding stale work
-- and visibility changes commit atomically with the original publication.
CREATE TABLE graph_jobs (
    id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    source_ref text NOT NULL REFERENCES source_refs(id),
    generation integer NOT NULL,
    stage text NOT NULL CHECK (stage IN ('extract','reassess','first','extra','backfill')),
    part integer NOT NULL DEFAULT 0 CHECK (part >= 0),
    claim text REFERENCES claims(id),
    strategy integer NOT NULL DEFAULT 1,
    input_key text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN
        ('pending','running','no_candidate','checked','done','obsolete','failed','uncertain')),
    attempts integer NOT NULL DEFAULT 0,
    first_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_until timestamptz,
    debit text REFERENCES usage_ledger(id),
    result text,
    UNIQUE NULLS NOT DISTINCT (source_ref,generation,stage,part,claim,strategy,input_key)
);
CREATE INDEX graph_due ON graph_jobs (stage,run_at,first_at,id) WHERE status='pending';
CREATE INDEX graph_running ON graph_jobs (lease_until) WHERE status='running';
CREATE INDEX graph_waiting ON graph_jobs (claim,stage,status);
CREATE INDEX graph_ref ON graph_jobs (source_ref,generation,status);

-- Last dispatch, separate for each author and source, survives process restarts.
CREATE TABLE graph_turns (
    scope text NOT NULL, target text NOT NULL, served timestamptz NOT NULL,
    PRIMARY KEY(scope,target)
);

CREATE FUNCTION register_graph_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE since timestamptz;
BEGIN
    IF TG_OP='UPDATE' AND NEW.generation=OLD.generation AND NEW.active=OLD.active THEN
        RETURN NEW;
    END IF;
    IF TG_OP='UPDATE' AND NEW.active AND NEW.generation>OLD.generation THEN
        -- The application has carried unaffected claims into this generation.
        -- Keep their queue age and every correction still awaiting a review.
        UPDATE graph_jobs j SET generation=NEW.generation
        WHERE j.source_ref=NEW.id AND j.generation=OLD.generation
          AND j.status IN ('pending','no_candidate','running')
          AND (j.claim IS NULL OR EXISTS (
            SELECT FROM claims c WHERE c.id=j.claim AND c.active AND c.generation=NEW.generation));
    END IF;
    WITH obsolete AS (
        UPDATE graph_jobs SET status='obsolete'
        WHERE source_ref=NEW.id AND status IN ('pending','running','no_candidate')
          AND (NOT NEW.active OR generation<>NEW.generation)
        RETURNING first_at,status
    ) SELECT min(first_at) INTO since FROM obsolete;

    IF NEW.active THEN
        IF TG_OP='UPDATE' AND NEW.generation>OLD.generation THEN
            INSERT INTO graph_jobs(source_ref,generation,stage,part,input_key,first_at)
            SELECT NEW.id,NEW.generation,'reassess',
                    coalesce(f.position,octet_length(left(NEW.body,greatest(0,strpos(NEW.body,c.excerpt)-1)))),a.id,
                    coalesce(since,a.created_at)
            FROM corrections a JOIN claims c ON c.id=a.claim
            LEFT JOIN search_fragments f ON f.claim=c.id
            WHERE c.source_ref=NEW.id AND c.generation=OLD.generation AND NOT c.active
            ON CONFLICT DO NOTHING;
            IF FOUND THEN RETURN NEW; END IF;
        ELSIF TG_OP='INSERT' AND NEW.version>1 THEN
            SELECT min(j.first_at) INTO since FROM source_refs r JOIN graph_jobs j ON j.source_ref=r.id
            WHERE r.kind=NEW.kind AND r.source_id=NEW.source_id AND r.version=NEW.version-1
                AND j.status='obsolete' AND j.generation=r.generation;
        END IF;
        INSERT INTO graph_jobs(source_ref,generation,stage,first_at)
        VALUES(NEW.id,NEW.generation,CASE WHEN NEW.generation>1 THEN 'reassess' ELSE 'extract' END,
               COALESCE(since,clock_timestamp()))
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER graph_register AFTER INSERT OR UPDATE OF generation,active ON source_refs
    FOR EACH ROW EXECUTE FUNCTION register_graph_source();

CREATE INDEX graph_source_item ON source_refs(item,kind,created_at DESC) WHERE active;
CREATE INDEX graph_evidence_failures ON evidence(item,created_at DESC)
    WHERE outcome IN ('failure','challenge');
CREATE INDEX graph_lexical ON source_refs USING gin(to_tsvector('simple',body)) WHERE active;

-- Search keys are hints. A claim retains its source version, exact text and
-- offset even when aliases are consolidated. No pairwise edges for shared terms.
CREATE TABLE search_fragments (
    claim text PRIMARY KEY REFERENCES claims(id),
    source_ref text NOT NULL REFERENCES source_refs(id),
    generation integer NOT NULL, position integer NOT NULL,
    strategy integer NOT NULL, features jsonb NOT NULL,
    UNIQUE(source_ref,generation,position,strategy)
);
CREATE TABLE fragment_features (
    claim text NOT NULL REFERENCES search_fragments(claim),
    channel text NOT NULL, feature text NOT NULL,
    indexed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(claim,channel,feature)
);
CREATE INDEX graph_postings ON fragment_features(channel,feature,indexed_at DESC,claim);
CREATE TABLE evaluation_cache (
    fingerprint text PRIMARY KEY,
    left_claim text NOT NULL REFERENCES claims(id),
    right_claim text NOT NULL REFERENCES claims(id),
    outcome text NOT NULL, expires_at timestamptz NOT NULL,
    debit text NOT NULL REFERENCES usage_ledger(id)
);
CREATE INDEX graph_cache_expiry ON evaluation_cache(expires_at);

ALTER TABLE usage_ledger ADD COLUMN workload text, ADD COLUMN actor text;
CREATE INDEX graph_concurrent ON usage_ledger(created_at) WHERE payer='official' AND run_status='running';
CREATE INDEX graph_request ON usage_ledger(event,created_at DESC) WHERE payer='official';
CREATE TABLE budget_counters (
    bucket timestamptz NOT NULL, scope text NOT NULL, unit text NOT NULL,
    charged numeric NOT NULL DEFAULT 0, outstanding numeric NOT NULL DEFAULT 0,
    requests bigint NOT NULL DEFAULT 0,
    PRIMARY KEY(bucket,scope,unit)
);

-- Attribution always uses dispatch time, including late settlement at rollover.
-- Keep unknown calls in outstanding until independently reconciled.
CREATE FUNCTION inference_usage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before_paid numeric:=0; before_hold numeric:=0;
        paid numeric:=0; hold numeric:=0;
BEGIN
    IF NEW.payer<>'official' OR NEW.workload IS NULL THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
        IF OLD.status='charged' THEN before_paid:=COALESCE(OLD.token_amount,OLD.amount,0);
        ELSE before_hold:=COALESCE(OLD.token_reserved,OLD.reserved,0); END IF;
    END IF;
    IF NEW.status='charged' THEN paid:=COALESCE(NEW.token_amount,NEW.amount,0);
    ELSE hold:=COALESCE(NEW.token_reserved,NEW.reserved,0); END IF;
    INSERT INTO budget_counters(bucket,scope,unit,charged,outstanding,requests)
        SELECT date_trunc(period,NEW.created_at,'UTC'),name,NEW.unit,
               paid-before_paid,hold-before_hold,(TG_OP='INSERT')::integer
        FROM (VALUES ('month','all'),('month',NEW.workload),('day','daily'),
                     ('day','author:'||NEW.actor),('minute','minute')) AS x(period,name)
        ORDER BY 1,2
    ON CONFLICT(bucket,scope,unit) DO UPDATE SET
        charged=budget_counters.charged+excluded.charged,
        outstanding=budget_counters.outstanding+excluded.outstanding,
        requests=budget_counters.requests+excluded.requests;
    RETURN NEW;
END $$;
CREATE TRIGGER inference_meter AFTER INSERT OR UPDATE OF status,amount,token_amount ON usage_ledger
    FOR EACH ROW EXECUTE FUNCTION inference_usage();
