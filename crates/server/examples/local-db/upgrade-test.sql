CREATE TABLE local_fixture(id text PRIMARY KEY);
INSERT INTO items(id,title,body,author)
    SELECT t,'Title','Result','alice' FROM unnest(ARRAY['a','b','review','linked','running','failed','fresh']) t;
INSERT INTO items(id,title,body,author,status) VALUES('draft','Title','Result','alice','draft');
INSERT INTO revisions(item,version,title,body,status,actor)
    SELECT id,version,title,body,status,author FROM items;
INSERT INTO usage_ledger(id,event,provider,run_status,status,total_tokens)
    SELECT 'run-'||s.item,j.id,'gateway','succeeded','charged',10
    FROM source_refs s JOIN graph_jobs j ON j.source_ref=s.id WHERE s.kind='item';
UPDATE graph_jobs j SET strategy=2,status='done',debit=u.id FROM usage_ledger u WHERE u.event=j.id;
INSERT INTO usage_ledger(id,event,provider,run_status,status,total_tokens)
    SELECT 'retry',event,'gateway','failed','charged',3 FROM usage_ledger WHERE id='run-a';
INSERT INTO claims(id,source_ref,generation,body,excerpt,kind,status)
    SELECT item,id,generation,body,body,'observation',CASE WHEN item='review' THEN 'reviewed' ELSE 'candidate' END
    FROM source_refs WHERE kind='item' AND item<>'fresh';
INSERT INTO search_fragments(claim,source_ref,generation,position,strategy,features)
    SELECT id,source_ref,generation,0,2,CASE WHEN id='a'
      THEN '{"analysisQuality":1,"proposition":"A finding.","resultQuote":"Result","concepts":[{"label":"Result","description":"Meaning"}]}'::jsonb
      ELSE '{"concepts":["Result"]}'::jsonb END FROM claims;
UPDATE claims SET excerpt='Result' WHERE id='a';
INSERT INTO fragment_features(claim,channel,feature) VALUES
    ('a','semantic','notes'),('a','semantic','retrieval'),('b','semantic','notes');
INSERT INTO concepts(id,name) VALUES ('result','Result'),('prior','Prior');
INSERT INTO mentions(claim,concept,label) VALUES ('a','result','Result'),('a','prior','Prior'),('b','result','Result');
-- a: one overlap and one independent term, b: legacy, fresh: no claims.
-- Neither invalidated nor wrong-version progress may contribute terms.
INSERT INTO progress_revisions(item,version,item_version,event,summary,conditions,question,sources,invalidated)
    SELECT s.item,1,s.version+(s.item='review')::int,j.id,'Summary','','',
        jsonb_build_array(jsonb_build_object('sourceRef',s.id,'generation',s.generation)
            || CASE WHEN s.item='b' THEN '{}'::jsonb ELSE
            '{"terms":[{"label":"Result","description":"Meaning","excerpt":"Result"},
                       {"label":"Independent","description":"Meaning","excerpt":"Title"}]}'::jsonb END),
        s.item='linked'
    FROM source_refs s JOIN graph_jobs j ON j.source_ref=s.id
    WHERE s.kind='item' AND s.item IN ('a','b','fresh','review','linked') AND j.stage='extract';
INSERT INTO relations(left_claim,right_claim,kind,reason)
    VALUES ('a','b','related','Example'),('b','a','supports','Other direction');
INSERT INTO graph_jobs(source_ref,generation,stage,claim,status,strategy)
    SELECT source_ref,generation,'first',id,id,2 FROM claims WHERE id IN ('running','failed');
INSERT INTO evidence(id,item,author,source,outcome,body,claim_id)
    VALUES ('entry','linked','alice','example','reference','Result','linked');
INSERT INTO usage_ledger(id,event,provider,run_status,status,total_tokens,failure_code)
    VALUES('rejected-link','prior-link','gateway','failed','charged',2,'output_rejected');
INSERT INTO graph_jobs(id,source_ref,generation,stage,claim,status,strategy,debit)
    SELECT 'prior-link',source_ref,generation,'first',id,'failed',2,'rejected-link' FROM claims WHERE id='a';
INSERT INTO usage_ledger(id,event,provider,run_status,status,total_tokens)
    VALUES('run-a-tail','a-tail','gateway','succeeded','charged',5);
INSERT INTO graph_jobs(id,source_ref,generation,stage,part,status,strategy,debit)
    SELECT 'a-tail',source_ref,generation,'extract',100,'done',2,'run-a-tail'
    FROM graph_jobs WHERE debit='run-a';
