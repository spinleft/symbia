-- The source registry has no path to private notes, drafts or private messages.
CREATE TABLE graph_instance(id text PRIMARY KEY DEFAULT gen_random_uuid()::text);
INSERT INTO graph_instance DEFAULT VALUES;
CREATE TABLE item_links (
 item text NOT NULL, version integer NOT NULL,
 target text NOT NULL, target_version integer NOT NULL,
 purpose text NOT NULL CHECK(purpose IN ('reading','evidence')), note text NOT NULL DEFAULT '',
 PRIMARY KEY(item, version, target, purpose),
 FOREIGN KEY(item,version) REFERENCES revisions(item,version),
 FOREIGN KEY(target,target_version) REFERENCES revisions(item,version),
 CHECK(item<>target)
);
CREATE INDEX reverse_link ON item_links(target,item,purpose,version);
CREATE INDEX incoming_evidence ON item_links(target,target_version,item,version) WHERE purpose='evidence';
CREATE TABLE source_refs (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
 kind text NOT NULL CHECK(kind IN ('item','question','comment','practice','evidence')),
 source_id text NOT NULL, item text REFERENCES items, author text NOT NULL REFERENCES users,
 version integer NOT NULL, generation integer NOT NULL DEFAULT 1,
 active boolean NOT NULL DEFAULT true, body text NOT NULL, correction text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(kind,source_id,version),
 original text GENERATED ALWAYS AS (CASE WHEN kind='item' THEN source_id END) STORED,
 question_id text GENERATED ALWAYS AS (CASE WHEN kind='question' THEN source_id END) STORED REFERENCES questions,
 comment_id text GENERATED ALWAYS AS (CASE WHEN kind='comment' THEN source_id END) STORED REFERENCES comments,
 practice_id text GENERATED ALWAYS AS (CASE WHEN kind='practice' THEN source_id END) STORED REFERENCES practices,
 evidence_id text GENERATED ALWAYS AS (CASE WHEN kind='evidence' THEN source_id END) STORED REFERENCES evidence,
 FOREIGN KEY(original,version) REFERENCES revisions(item,version),
 CHECK((kind='practice')=(item IS NULL)),CHECK(kind<>'item' OR item=source_id)
);
CREATE INDEX source_parent ON source_refs(item,version);
CREATE INDEX source_practice ON source_refs(practice_id) WHERE practice_id IS NOT NULL;
CREATE TABLE claims (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
 source_ref text NOT NULL REFERENCES source_refs, generation integer NOT NULL,
 body text NOT NULL, excerpt text NOT NULL, kind text NOT NULL, conditions text NOT NULL DEFAULT '',
 version integer NOT NULL DEFAULT 1, active boolean NOT NULL DEFAULT true,
 status text NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','reviewed','disputed','superseded')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE evidence ADD FOREIGN KEY(claim_id) REFERENCES claims;
ALTER TABLE practice_links ADD FOREIGN KEY(claim_id) REFERENCES claims;
CREATE TABLE claim_reviews (
 claim text NOT NULL REFERENCES claims, version int NOT NULL, actor text NOT NULL REFERENCES users,
 status text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(claim,version)
);
CREATE INDEX claims_source ON claims(source_ref,generation);
CREATE INDEX claims_recent ON claims(created_at DESC,id);
CREATE TABLE concepts (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text, name text NOT NULL, description text NOT NULL DEFAULT ''
);
CREATE INDEX concept_name ON concepts(lower(name));
CREATE TABLE mentions (
 claim text REFERENCES claims, concept text REFERENCES concepts, label text NOT NULL, locked bool NOT NULL DEFAULT false,
 PRIMARY KEY(claim,concept)
);
CREATE INDEX by_concept ON mentions(concept,claim);
CREATE INDEX by_alias ON mentions(lower(label),concept);
CREATE TABLE concept_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, claim text REFERENCES claims,
 previous text REFERENCES concepts, current_id text REFERENCES concepts,
 actor text NOT NULL REFERENCES users, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE relations (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text, left_claim text NOT NULL REFERENCES claims,
 right_claim text NOT NULL REFERENCES claims, kind text NOT NULL, reason text NOT NULL,
 conditions text NOT NULL DEFAULT '', uncertainty text NOT NULL DEFAULT '',
 active bool NOT NULL DEFAULT true, disputed bool NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(left_claim<>right_claim), UNIQUE(left_claim,right_claim,kind)
);
CREATE INDEX reverse_relation ON relations(right_claim,left_claim);
CREATE TABLE corrections (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text, claim text NOT NULL REFERENCES claims,
 version integer NOT NULL, author text NOT NULL REFERENCES users, body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(claim,version)
);
-- Avoid interpreting a quotation as a second, independent experiment.
-- Only evidence links, never suggested reading, carry support dependencies.
-- Only versioned evidence propagates a withdrawal. Materialize at most
-- 257 distinct upstream revisions in a read. An incomplete check never
-- authorizes a recommendation. Neither semantic nor reading links recurse.
CREATE FUNCTION evidence_current(root text, rev int) RETURNS boolean LANGUAGE sql STABLE AS $$
 WITH RECURSIVE ancestors(item,version) AS (
   SELECT root,rev UNION
   SELECT l.target,l.target_version FROM ancestors a
     JOIN item_links l ON l.item=a.item AND l.version=a.version AND l.purpose='evidence'
 ), bounded AS MATERIALIZED (SELECT * FROM ancestors LIMIT 257)
 SELECT count(*)<=256 AND bool_and(
     i.version=a.version AND i.status NOT IN ('withdrawn','draft')
     AND NOT EXISTS (SELECT FROM practice_links d JOIN practices p ON p.id=d.practice
                     WHERE d.item=a.item AND d.cited AND p.withdrawn))
 FROM bounded a JOIN items i ON i.id=a.item
$$;
CREATE VIEW link_status AS
 SELECT l.*,CASE
   WHEN t.status IN ('withdrawn','draft') THEN 'withdrawn'
   WHEN t.version<>l.target_version OR (l.purpose='evidence' AND NOT evidence_current(t.id,l.target_version)) THEN 'changed'
   ELSE 'current' END AS state
 FROM item_links l JOIN items t ON t.id=l.target;

CREATE FUNCTION source_visible(s source_refs) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT s.active AND CASE WHEN s.kind='practice' THEN
   EXISTS(SELECT FROM practices WHERE id=s.source_id AND NOT withdrawn)
 ELSE EXISTS(SELECT FROM items i WHERE i.id=s.item
   AND i.status NOT IN ('withdrawn','draft') AND (s.kind<>'item' OR i.version=s.version)) END
$$;
CREATE FUNCTION source_supported(s source_refs, quote text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT source_visible(s) AND (s.kind<>'item' OR NOT EXISTS(
   SELECT FROM link_status l WHERE l.item=s.item AND l.version=s.version
     AND l.purpose='evidence' AND l.state<>'current'
     AND (quote IS NULL OR l.note='' OR strpos(s.body,l.note)=0 OR strpos(quote,l.note)>0 OR strpos(l.note,quote)>0)
 )) AND NOT EXISTS (
    SELECT FROM practice_links dp JOIN practices p ON p.id=dp.practice
    WHERE dp.item=s.item AND dp.cited AND p.withdrawn AND s.kind='item')
$$;
CREATE VIEW live_claims AS
 SELECT c.* FROM claims c JOIN source_refs s ON c.source_ref=s.id
 WHERE c.active AND c.status<>'superseded' AND source_supported(s,c.excerpt) AND c.generation=s.generation;
CREATE VIEW live_relations AS
 SELECT r.* FROM relations r JOIN live_claims l ON l.id=r.left_claim
 JOIN live_claims x ON x.id=r.right_claim WHERE r.active;
ALTER TABLE public_answers ADD COLUMN revision integer NOT NULL DEFAULT 1;
CREATE TABLE answer_blocks (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text, answer text NOT NULL REFERENCES public_answers ON DELETE CASCADE,
 position integer NOT NULL, body text NOT NULL CHECK(length(trim(body))>0), UNIQUE(answer,position)
);
CREATE INDEX answer_block_pairs ON answer_blocks USING gin(search_pairs(body));
-- An independent group can support the exact same wording. All members
-- within one group are required. Empty groups can never authorize output.
CREATE TABLE block_inputs (
 block text NOT NULL REFERENCES answer_blocks ON DELETE CASCADE,
 source_ref text NOT NULL REFERENCES source_refs, generation int NOT NULL, group_no int NOT NULL DEFAULT 1,
 claim text REFERENCES claims, claim_version int,
 UNIQUE NULLS NOT DISTINCT(block,group_no,source_ref,claim),
 CHECK((claim IS NULL)=(claim_version IS NULL))
);
CREATE INDEX block_sources ON block_inputs(source_ref,generation,block);
CREATE INDEX block_claims ON block_inputs(claim,claim_version);
-- Model responses have to cite every known challenge to the precise
-- inputs they use. A new failure can arrive after the answer was published.
CREATE FUNCTION accounted_for(d block_inputs,s source_refs) RETURNS boolean LANGUAGE sql STABLE AS $$
 WITH parents(item) AS (
    SELECT s.item WHERE s.item IS NOT NULL
    UNION SELECT l.item FROM practice_links l WHERE l.practice=s.practice_id
 ), objections(id) AS (
    SELECT r.id FROM parents p JOIN evidence e ON e.item=p.item
    JOIN source_refs r ON r.kind='evidence' AND r.source_id=e.id AND r.active
    WHERE e.outcome IN ('failure','challenge') AND (e.claim_id IS NULL OR e.claim_id=d.claim)
    UNION ALL
    SELECT r.id FROM parents p JOIN practice_links l ON l.item=p.item
    JOIN practices pr ON pr.id=l.practice AND NOT pr.withdrawn
    JOIN source_refs r ON r.kind='practice' AND r.practice_id=pr.id AND r.active
    WHERE l.evidence_id IS NULL AND pr.entry->>'outcome'='failure' AND (l.claim_id IS NULL OR l.claim_id=d.claim)
    UNION ALL
    SELECT c.source_ref FROM live_relations rel
    JOIN claims c ON c.id=CASE WHEN rel.left_claim=d.claim THEN rel.right_claim ELSE rel.left_claim END
    WHERE d.claim IS NOT NULL AND rel.kind='conflicts' AND d.claim IN (rel.left_claim,rel.right_claim)
 )
 SELECT NOT EXISTS(SELECT FROM objections o WHERE NOT EXISTS (
     SELECT FROM block_inputs i WHERE i.block=d.block AND i.group_no=d.group_no AND i.source_ref=o.id))
$$;
CREATE VIEW live_blocks AS
 SELECT b.*,support.sources FROM answer_blocks b
 CROSS JOIN LATERAL (
   SELECT jsonb_agg(jsonb_build_object('id',s.source_id,'sourceRef',s.id,'version',s.version,
      'title',CASE WHEN s.kind='practice' THEN 'Practice' ELSE i.title END,
      'type',s.kind,
      'itemId',s.item,'claim',d.claim) ORDER BY s.id) sources
   FROM block_inputs d JOIN source_refs s ON s.id=d.source_ref
   LEFT JOIN items i ON i.id=s.item LEFT JOIN live_claims c ON c.id=d.claim
   WHERE d.block=b.id GROUP BY d.group_no
   HAVING bool_and(source_supported(s,c.excerpt) AND accounted_for(d,s) AND s.generation=d.generation AND
     (d.claim IS NULL OR (c.id IS NOT NULL AND c.version=d.claim_version AND c.source_ref=s.id)))
   ORDER BY d.group_no LIMIT 1
 ) support;
CREATE OR REPLACE VIEW visible_answers AS
 SELECT a.id,a.question AS "questionId",prompt.item AS "itemId",prompt.body AS question,a.version,a.requester AS "requestedBy",
   (SELECT jsonb_agg(DISTINCT ref) FROM jsonb_array_elements(parts.blocks) elem
       CROSS JOIN LATERAL jsonb_array_elements(elem->'sources') ref) AS sources,
   parts.answer AS answer, a.created_at AS "createdAt",a.revision,parts.blocks
 FROM public_answers a JOIN questions prompt ON prompt.id=a.question JOIN items q ON q.id=prompt.item AND q.version=a.version
 CROSS JOIN LATERAL (
   SELECT string_agg(b.body,E'\n\n' ORDER BY b.position) AS answer,
     jsonb_agg(jsonb_build_object('id',b.id,'body',b.body,'sources',b.sources) ORDER BY b.position) AS blocks
   FROM live_blocks b WHERE b.answer=a.id
 ) parts
 WHERE a.status='published' AND parts.answer IS NOT NULL
    AND q.status NOT IN ('withdrawn','draft');
-- Register only material visible on the public side. Revision rows exist
-- before their corresponding source is created, even for approved agent posts.
CREATE FUNCTION capture_graph_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent items%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='revisions' THEN
   SELECT * INTO STRICT parent FROM items WHERE id=NEW.item;
   UPDATE source_refs SET active=false WHERE item=parent.id AND active
    AND (kind='item' OR NEW.status IN ('withdrawn','draft'));
   IF NEW.status NOT IN ('withdrawn','draft') AND parent.author <> 'symbia' THEN
     INSERT INTO source_refs(kind,source_id,item,author,version,body)
       VALUES('item',parent.id,parent.id,parent.author,NEW.version,concat_ws(E'\n',NEW.title,NEW.body,NEW.conditions));
   END IF;
 ELSIF TG_TABLE_NAME='questions' THEN
   INSERT INTO source_refs(kind,source_id,item,author,version,body)
     VALUES('question',NEW.id,NEW.item,NEW.author,1,NEW.body);
 ELSIF TG_TABLE_NAME='comments' THEN
   SELECT * INTO STRICT parent FROM items WHERE id=NEW.item;
   IF NEW.author<>'symbia' AND parent.status NOT IN ('withdrawn','draft') THEN
     INSERT INTO source_refs(kind,source_id,item,author,version,body)
       VALUES('comment',NEW.id,NEW.item,NEW.author,1,NEW.body);
   END IF;
 ELSIF TG_TABLE_NAME='evidence' THEN
   INSERT INTO source_refs(kind,source_id,item,author,version,body)
     VALUES('evidence',NEW.id,NEW.item,NEW.author,1,concat_ws(E'\n',NEW.outcome,NEW.body));
 ELSIF NEW.withdrawn THEN
   UPDATE source_refs SET active=false WHERE kind='practice' AND source_id=NEW.id AND active;
 ELSE
   INSERT INTO source_refs(kind,source_id,author,version,body)
     VALUES('practice',NEW.id,NEW.author,1,NEW.entry::text) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_revision AFTER INSERT ON revisions FOR EACH ROW EXECUTE FUNCTION capture_graph_source();
CREATE TRIGGER capture_question AFTER INSERT ON questions FOR EACH ROW EXECUTE FUNCTION capture_graph_source();
CREATE TRIGGER capture_comment AFTER INSERT ON comments FOR EACH ROW EXECUTE FUNCTION capture_graph_source();
CREATE TRIGGER capture_feedback AFTER INSERT ON evidence FOR EACH ROW EXECUTE FUNCTION capture_graph_source();
CREATE TRIGGER capture_practice AFTER INSERT OR UPDATE OF withdrawn ON practices FOR EACH ROW EXECUTE FUNCTION capture_graph_source();

CREATE FUNCTION refresh_answer_dependents() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.generation=NEW.generation AND OLD.active=NEW.active THEN RETURN NEW; END IF;
 UPDATE public_answers a SET revision=revision+1
 WHERE a.status='published' AND a.id IN (
   SELECT b.answer FROM block_inputs d JOIN answer_blocks b ON d.block=b.id
   WHERE d.source_ref=OLD.id AND d.generation=OLD.generation
 );
 UPDATE progress_revisions SET invalidated=true WHERE NOT invalidated
    AND sources @> jsonb_build_array(jsonb_build_object('sourceRef',OLD.id));
 RETURN NEW;
END $$;
CREATE TRIGGER refresh_affected AFTER UPDATE OF generation,active ON source_refs
 FOR EACH ROW EXECUTE FUNCTION refresh_answer_dependents();

-- Notify clients even when only a single part of a public answer changes.
CREATE FUNCTION refresh_disputes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text; endpoints text[];
BEGIN
 IF TG_TABLE_NAME='claims' THEN
   endpoints:=ARRAY[NEW.id];
 ELSIF TG_TABLE_NAME='relations' THEN
   IF NEW.kind<>'conflicts' THEN RETURN NULL; END IF;
   endpoints:=ARRAY[NEW.left_claim,NEW.right_claim];
 ELSIF TG_TABLE_NAME='practice_links' THEN
   IF NEW.evidence_id IS NOT NULL OR NOT EXISTS(
        SELECT FROM practices WHERE id=NEW.practice AND entry->>'outcome'='failure') THEN RETURN NULL; END IF;
   IF NEW.claim_id IS NULL THEN target:=NEW.item;
   ELSE endpoints:=ARRAY[NEW.claim_id]; END IF;
 ELSE
   IF NEW.outcome NOT IN ('failure','challenge') THEN RETURN NULL; END IF;
   IF NEW.claim_id IS NULL THEN target:=NEW.item;
   ELSE endpoints:=ARRAY[NEW.claim_id]; END IF;
 END IF;
 UPDATE public_answers a SET revision=a.revision+1 WHERE a.status='published' AND a.id IN (
   SELECT b.answer FROM answer_blocks b JOIN block_inputs d ON d.block=b.id
   WHERE d.claim=ANY(endpoints) OR d.source_ref IN (
      SELECT id FROM source_refs WHERE item=target AND active
      UNION ALL SELECT r.id FROM practice_links l JOIN source_refs r ON r.practice_id=l.practice
                WHERE l.item=target AND r.active)
 );
 UPDATE progress_revisions SET invalidated=true WHERE item=target AND NOT invalidated;
 RETURN NULL;
END $$;
CREATE TRIGGER refresh_claim_status AFTER UPDATE OF status ON claims FOR EACH ROW
 WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION refresh_disputes();
CREATE TRIGGER dispute_feedback AFTER INSERT ON evidence FOR EACH ROW EXECUTE FUNCTION refresh_disputes();
CREATE TRIGGER dispute_practice AFTER INSERT ON practice_links FOR EACH ROW EXECUTE FUNCTION refresh_disputes();
CREATE TRIGGER dispute_link AFTER INSERT OR UPDATE OF active,kind ON relations FOR EACH ROW EXECUTE FUNCTION refresh_disputes();

CREATE FUNCTION graph_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ref source_refs%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='public_answers' THEN
   IF NEW.revision<>OLD.revision AND NEW.status='published' THEN
     PERFORM record_public_change('answer',NEW.id,(SELECT item FROM questions WHERE id=NEW.question),NEW.version,NEW.revision,
       CASE WHEN EXISTS(SELECT FROM visible_answers WHERE id=NEW.id) THEN 'published' ELSE 'invalidated' END);
   END IF;
   RETURN NULL;
 ELSIF TG_TABLE_NAME='claims' THEN
   SELECT * INTO ref FROM source_refs WHERE id=NEW.source_ref;
 ELSIF TG_TABLE_NAME='relations' THEN
   SELECT s.* INTO ref FROM source_refs s JOIN claims c ON c.source_ref=s.id WHERE c.id=NEW.left_claim;
 ELSIF TG_TABLE_NAME='mentions' THEN
   SELECT s.* INTO ref FROM source_refs s JOIN claims c ON c.source_ref=s.id WHERE c.id=NEW.claim;
 ELSE
   ref:=NEW;
 END IF;
 PERFORM record_public_change('graph',ref.id,ref.item,ref.version,ref.generation,
    CASE WHEN ref.active THEN 'published' ELSE 'invalidated' END);
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER notify_answer AFTER UPDATE ON public_answers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION graph_changes();
CREATE CONSTRAINT TRIGGER notify_graph AFTER INSERT OR UPDATE ON source_refs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION graph_changes();
CREATE CONSTRAINT TRIGGER notify_claim AFTER INSERT OR UPDATE ON claims DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION graph_changes();
CREATE CONSTRAINT TRIGGER notify_relation AFTER INSERT OR UPDATE ON relations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION graph_changes();
CREATE CONSTRAINT TRIGGER notify_mention AFTER UPDATE ON mentions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION graph_changes();

-- Synchronous reads above do not rely on this queue. The queue delivers
-- refresh events to other clients in bounded pages, even with no AI budget.
CREATE TABLE evidence_refresh (
 item text NOT NULL, version integer NOT NULL, last_child text NOT NULL DEFAULT '', last_version int NOT NULL DEFAULT 0,
 queued_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished boolean NOT NULL DEFAULT false,
 PRIMARY KEY(item,version), FOREIGN KEY(item,version) REFERENCES revisions(item,version)
);
CREATE INDEX refresh_waiting ON evidence_refresh(queued_at) WHERE NOT finished;
CREATE FUNCTION queue_evidence_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.kind='item' THEN
    INSERT INTO evidence_refresh(item,version) VALUES (NEW.item,NEW.version) ON CONFLICT DO NOTHING;
 ELSIF NEW.kind='practice' THEN
    INSERT INTO evidence_refresh(item,version)
     SELECT i.id,i.version FROM practice_links dp JOIN items i ON dp.item=i.id
     WHERE dp.cited AND dp.practice=NEW.source_id ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER queue_evidence AFTER UPDATE OF active ON source_refs
 FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION queue_evidence_change();

CREATE FUNCTION refresh_evidence_batch() RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE job evidence_refresh%ROWTYPE; child record; processed int:=0;
BEGIN
 SELECT * INTO job FROM evidence_refresh WHERE NOT finished
 ORDER BY queued_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;
 FOR child IN
    SELECT l.item,l.version,i.author,i.version AS current_version,i.status
      FROM item_links l JOIN items i ON i.id=l.item
      WHERE l.target=job.item AND l.target_version=job.version AND l.purpose='evidence'
        AND (l.item,l.version)>(job.last_child,job.last_version)
      ORDER BY l.item,l.version LIMIT 48
 LOOP
    processed:=processed+1;
    job.last_child:=child.item;
    job.last_version:=child.version;
    IF child.current_version<>child.version
       OR child.status IN ('withdrawn','draft') THEN CONTINUE; END IF;
    INSERT INTO evidence_refresh(item,version) VALUES(child.item,child.version) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO notices(id,owner,item,message) VALUES(gen_random_uuid()::text,child.author,child.item,
       '引用依据发生变化，请复核相关结论 · Cited evidence changed');
    END IF;
    PERFORM record_public_change('item',child.item,child.item,child.version,NULL,'published');
    UPDATE public_answers a SET revision=a.revision+1 WHERE a.status='published' AND a.id IN (
      SELECT b.answer FROM source_refs s JOIN block_inputs d ON s.id=d.source_ref
      JOIN answer_blocks b ON d.block=b.id
      WHERE s.item=child.item AND s.version=child.version AND s.kind='item' AND s.active
    );
    UPDATE progress_revisions SET invalidated=true WHERE item=child.item AND NOT invalidated;
 END LOOP;
 UPDATE evidence_refresh SET finished=processed<48,last_child=job.last_child,
    last_version=job.last_version,queued_at=clock_timestamp()
 WHERE item=job.item AND version=job.version;
 RETURN true;
END $$;
