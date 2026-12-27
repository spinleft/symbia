//! Questions are deliberate requests. Extracted question-like text never
//! subscribes the author, requests a paid response, or merges two articles.
use super::*;

async fn follow(db: &mut Db, user: &str, question: &str) -> Result<()> {
    run!(
        db,
        "INSERT INTO demands(question,author) VALUES($1,$2) ON CONFLICT DO NOTHING",
        question,
        user
    );
    Ok(())
}

pub(super) async fn add(db: &mut Db, user: &str, parent: &str, body: &str) -> Result<String> {
    let question = id();
    check(
        run!(
            db,
            "INSERT INTO questions(id,item,author,body) VALUES($1,$2,$3,$4)
        ON CONFLICT(item,body) DO NOTHING",
            &question,
            parent,
            user,
            body
        ) == 1,
        409,
        "That question already exists on this content",
    )?;
    follow(db, user, &question).await?;
    Ok(question)
}

pub(super) async fn act(db: &mut Db, a: &Actor<'_>, r: &Action<'_>) -> Result<V> {
    check(a.session, 403, "Browser session required")?;
    let (t, d, u) = (r.target, r.data, a.owner);
    if r.route == "/items/{id}/questions" {
        let parent = community::lock(db, t).await?;
        check(
            parent["version"] == d["version"],
            409,
            "Content changed. Refresh before asking.",
        )?;
        let question = add(db, u, t, s(d, "body")).await?;
        community::notify(
            db,
            t,
            "收到新问题 · New question",
            Some(u),
            Some(&question),
            None,
        )
        .await?;
        return Ok(json!({"ok":true,"id":question}));
    }
    let q = one!(
        db,
        "SELECT q.item,q.author,q.status,q.revision FROM questions q
        JOIN items i ON i.id=q.item WHERE q.id=$1 AND i.status='published'
        FOR SHARE OF i FOR UPDATE OF q",
        t
    );
    check(!q.is_null(), 404, "Question unavailable")?;
    if r.route == "/questions/{id}/follow" {
        follow(db, u, t).await?;
        let demands: i64 = sqlx::query_scalar("SELECT count(*) FROM demands WHERE question=$1")
            .bind(t)
            .fetch_one(&mut *db)
            .await?;
        return Ok(json!({"ok":true,"demands":demands}));
    }
    check(q["author"] == u || a.admin, 403, "Question author required")?;
    check(
        q["revision"] == d["revision"],
        409,
        "Question changed. Refresh before updating.",
    )?;
    if d["status"] != q["status"] {
        run!(
            db,
            "UPDATE questions SET status=$2,revision=revision+1 WHERE id=$1",
            t,
            s(d, "status")
        );
        run!(db,"INSERT INTO notices(id,owner,item,question_id,message)
            SELECT gen_random_uuid()::text,d.author,q.item,q.id,'问题进度已更新 · Question status changed'
            FROM demands d JOIN questions q ON q.id=d.question WHERE q.id=$1 AND d.author<>$2",t,u);
        audit(db, u, "question-status", t).await?;
    }
    Ok(ok())
}
