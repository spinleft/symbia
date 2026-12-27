-- Run after seed-content in the local bootstrap transaction. Keep the normal
-- source and job triggers active. Only the development worker processes jobs.
DO $seed$
BEGIN
    IF current_database() <> 'symbia_local_dev' THEN
        RAISE EXCEPTION 'Social fixtures require the symbia_local_dev database';
    END IF;
    -- The first question doubles as an installation marker. Rerunning the
    -- bootstrap must preserve unbookmarks, deleted notes and read receipts.
    IF EXISTS (SELECT FROM questions WHERE id = 'garden-question') THEN
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT FROM items WHERE id = 'garden' AND author = 'alice' AND version = 1) THEN
        RAISE EXCEPTION 'Seed the local posts before the social fixtures';
    END IF;

    INSERT INTO questions (id, item, author, body, status, created_at) VALUES
        ('garden-question', 'garden', 'alice', '读完好几本书才想清楚的联系，要不要先保留？', 'partial', now() - interval '96 minutes'),
        ('starter-question', 'starter', 'alice', '小样的发酵进度能代表整盆面团吗？', 'open', now() - interval '2 days'),
        ('translation-question', 'translation', 'alice', '不同译本之间有没有方便的段落对照方法？', 'partial', now() - interval '3 days');
    INSERT INTO demands (question, author) VALUES
        ('garden-question', 'alice'), ('garden-question', 'carol'), ('garden-question', 'bob'),
        ('starter-question', 'alice'), ('starter-question', 'mai'),
        ('translation-question', 'alice'), ('translation-question', 'zhou');

    INSERT INTO comments (id, item, author, question_id, parent, body, created_at) VALUES
        ('garden-side', 'garden', 'zhou', NULL, NULL,
         '我在旁注里写下当时的问题，比只留页码好找得多。你会保留已经有答案的问题吗？', now() - interval '80 minutes'),
        ('garden-reply', 'garden', 'alice', NULL, 'garden-side',
         '会，我偶尔会把新答案写在旧答案的下面，日期也一起留着。', now() - interval '64 minutes'),
        ('garden-example', 'garden', 'bob', NULL, NULL,
         '把反例单独标出来这个做法很实用。之前回看时，常常忘记自己当时为什么不同意。', now() - interval '42 minutes'),
        ('garden-answer', 'garden', 'zhou', 'garden-question', NULL,
         '我会把暂时说不清的链接留到下次重读。有时读到第三本书，才看懂前两本的联系。', now() - interval '9 minutes'),
        ('translation-answer', 'translation', 'carol', 'translation-question', NULL,
         '我们读书会记章节名和段落开头的几个字。碰到译本分段不一样，就找这一段里的人名或地名。', now() - interval '2 days'),
        ('sound-stop', 'sound', 'zhou', NULL, NULL,
         '很想听一下进站那一段，刹车时的尖声会不会更难比较？', now() - interval '4 hours'),
        ('sound-reply', 'sound', 'carol', NULL, 'sound-stop',
         '那段刹车声只有一瞬间，耳机还没换好就过去了。我把它剪出来单独循环了。', now() - interval '3 hours'),
        ('source-context', 'source', 'mai', NULL, NULL,
         '我会把段落编号和小节标题一起保留，回看原文比较方便。', now() - interval '2 hours'),
        ('bread-heat', 'interleave', 'mai', NULL, NULL,
         '我会把温度计放在烤盘旁边看，每次开门之后恢复的时间都不同。', now() - interval '12 hours');

    -- Feed totals are computed from these rows, never copied from sample counters.
    INSERT INTO marks (owner, kind, target) VALUES
        ('alice', 'creator', 'carol'), ('bob', 'creator', 'alice'),
        ('carol', 'creator', 'alice'), ('zhou', 'creator', 'alice'),
        ('alice', 'bookmark', 'sound'), ('alice', 'bookmark', 'margins'), ('alice', 'bookmark', 'remember'),
        ('bob', 'bookmark', 'garden'), ('zhou', 'bookmark', 'garden'), ('carol', 'bookmark', 'source'),
        ('mai', 'bookmark', 'interleave'), ('zhou', 'bookmark', 'sound'),
        ('bob', 'like', 'garden'), ('carol', 'like', 'garden'), ('mai', 'like', 'garden'), ('zhou', 'like', 'garden'),
        ('carol', 'like', 'source'), ('mai', 'like', 'source'), ('zhou', 'like', 'source'),
        ('bob', 'like', 'sound'), ('zhou', 'like', 'sound'), ('mai', 'like', 'interleave'),
        ('bob', 'like', 'index'), ('carol', 'like', 'interleave'), ('mai', 'like', 'remember');

    INSERT INTO notices (id, owner, item, question_id, comment_id, message, seen, created_at)
    SELECT 'notice-' || c.id, 'alice', c.item, c.question_id, c.id,
           CASE WHEN c.question_id IS NULL THEN '收到新讨论 · New comment' ELSE '问题收到回答 · New answer' END,
           c.id IN ('bread-heat', 'translation-answer', 'garden-side'), c.created_at
    FROM comments c WHERE c.id IN ('garden-example', 'garden-answer', 'garden-side', 'translation-answer', 'bread-heat');
    INSERT INTO notices (id, owner, item, message, created_at)
    SELECT 'notice-sound', 'alice', id, '关注的作者发布了新帖 · New post from a creator you follow', created_at
    FROM items WHERE id = 'sound';

    INSERT INTO evidence (id, item, author, source, outcome, body, used_version, linked_version, created_at) VALUES
        ('garden-trial-0', 'garden', 'bob', 'self:bob', 'success',
         '我给两条相反的建议各补了适用条件，重读时马上看出了样本范围的差别。', 1, 1, now() - interval '58 minutes'),
        ('garden-trial-1', 'garden', 'carol', 'self:carol', 'partial',
         '在读书会上用一句话标明补充关系很方便。遇到三本书各说一半时，还是得画表。', 1, 1, now() - interval '48 minutes'),
        ('garden-trial-2', 'garden', 'zhou', 'self:zhou', 'failure',
         '我试着删掉一条只标了书名的链接。后来想起书里还有个相似的广场，却没能找回那一页。', 1, 1, now() - interval '36 minutes'),
        ('sound-trial-0', 'sound', 'zhou', 'self:zhou', 'success',
         '我把进站声剪成循环片段，终于能在同一次刹车声上对照两副耳机。', 1, 1, now() - interval '72 minutes');
    INSERT INTO practices (id, author, source, entry, created_at) VALUES
        ('garden-practice', 'bob', 'self:bob',
         '{"title":"重读两篇结论相反的研究笔记","outcome":"success","conditions":"在同一问题下，比较两项研究中受访者的差异。",
           "details":{"steps":[{"action":"把结论相反的两段摘录连起来。","observation":"只看摘录，没法解释差别。"},
                               {"action":"回到原文，给链接补上调查对象。","observation":"一组只访问了新成员，另一组还包括老成员。"}]}}',
         now() - interval '46 minutes');
    INSERT INTO practice_links (practice, item, version, used_version, evidence_id)
        VALUES ('garden-practice', 'garden', 1, 1, 'garden-trial-0');

    INSERT INTO tasks (id, item, title, created_at) VALUES
        ('headphones', 'sound', '用同一段地铁录音对比耳机，音量会影响结果吗？', now() - interval '1 hour'),
        ('context', 'source', '多读引文的上一段，能发现哪些容易忽略的限制？', now() - interval '3 hours');

    -- Match save_note's SHA-256 of the compact JSON array for manual entries
    -- without details, so resubmitting the same note is a genuine duplicate.
    INSERT INTO experiences (id, owner, title, summary, conditions, outcome, origin, fingerprint, created_at)
    SELECT id, 'alice', title, summary, conditions, outcome, 'manual',
           encode(sha256(convert_to(array_to_json(ARRAY[title, summary, conditions, outcome])::text, 'UTF8')), 'hex'),
           now() - age
    FROM (VALUES
        ('note-bridge', '桥上的风声，怎样剪掉接缝？', '在车流声持续的地方交叉淡化，戴上耳机检查节奏有没有中断。', '骑行录音，立体声，阵风明显', 'partial', interval '1 day'),
        ('note-bread', '比较两种面包配方时控制炉温', '在开始和结束时各烤一批原配方，记录失水量和温度变化。', '家用烤箱，连续烘烤四批面团', 'success', interval '3 days'),
        ('note-backup', '在空目录验证笔记备份', '在新目录恢复压缩包，随机打开三篇带图片的笔记。换成相对路径后，图片都能正常显示。', '跨设备迁移笔记库', 'success', interval '5 days')
    ) AS notes(id, title, summary, conditions, outcome, age);
END
$seed$;
