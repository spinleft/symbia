//! One event per public thread. Mutations replace its ID in the same transaction
//! as the comment. Network I/O only starts after the reservation has committed.
use super::*;

pub async fn next_discussion_seconds(pool: &PgPool) -> Result<Option<f64>> {
    Ok(sqlx::query_scalar(
        "SELECT extract(epoch FROM least(
            (SELECT greatest(run_at, (SELECT served FROM graph_turns
                WHERE scope='blocked-stage' AND target='discussion'))
             FROM discussion_jobs WHERE status='pending'
               AND EXISTS(SELECT FROM agents WHERE id='curator' AND enabled AND owner IS NULL)
             ORDER BY run_at LIMIT 1),
            (SELECT min(lease_until) FROM discussion_jobs WHERE status='running')
         )-clock_timestamp())::float8",
    )
    .fetch_one(pool)
    .await?)
}

#[derive(PartialEq)]
struct Thread {
    input: V,
    total: i32,
    actor: String,
}

// Read the same public projection during reservation and publication. Keep
// attribution for the daily limit separate from the data sent to the model.
async fn thread(db: &mut Db, item: &str) -> Result<Option<Thread>> {
    let comments = rows!(
        db,
        "SELECT id,body,parent,author,count(*) OVER ()::int AS total
         FROM discussion_comments WHERE item=$1 ORDER BY created_at DESC,id DESC LIMIT 64",
        item
    );
    let Some(last) = comments.first() else {
        return Ok(None);
    };
    let title: Option<String> =
        sqlx::query_scalar("SELECT title FROM items WHERE id=$1 AND status='published'")
            .bind(item)
            .fetch_optional(db)
            .await?;
    Ok(title.map(|title| Thread {
        input: discussion::input(&title, &comments),
        total: int(last, "total"),
        actor: s(last, "author").to_owned(),
    }))
}

pub async fn step_discussion(pool: &PgPool, budget: &Budget) -> Result<bool> {
    if !budget.discussion_enabled() {
        return Ok(false);
    }
    let mut db = pool.begin().await?;
    let Some((event, item)) = sqlx::query_as::<_, (String, String)>(
        "SELECT id,item FROM discussion_jobs
         WHERE status='pending' AND run_at<=now()
           AND NOT EXISTS(SELECT FROM graph_turns WHERE scope='blocked-stage'
               AND target='discussion' AND served>now())
         ORDER BY run_at,first_at,id LIMIT 1 FOR UPDATE SKIP LOCKED",
    )
    .fetch_optional(&mut *db)
    .await?
    else {
        return Ok(false);
    };
    if let Err(e) = verify(&mut db, "curator", None, &[]).await {
        return if e.status == 403 { Ok(false) } else { Err(e) };
    }
    let Some(snapshot) = thread(&mut db, &item).await? else {
        run!(db, "DELETE FROM discussion_jobs WHERE id=$1", &event);
        db.commit().await?;
        return Ok(true);
    };
    let selected = array(&snapshot.input["comments"]);
    if selected.is_empty() || !meter::fits_discussion(&snapshot.input) {
        run!(
            db,
            "UPDATE discussion_jobs SET status='failed' WHERE id=$1",
            &event
        );
        db.commit().await?;
        return Ok(true);
    }
    let Some(debit) = budget
        .claim(&mut db, &event, "discussion", &snapshot.actor)
        .await?
    else {
        run!(
            db,
            "UPDATE discussion_jobs SET run_at=now()+interval '1 minute' WHERE id=$1",
            &event
        );
        db.commit().await?;
        return Ok(true);
    };
    let partial = selected.len() < snapshot.total as usize
        || selected.iter().any(|comment| comment["truncated"] == true);
    run!(
        db,
        "UPDATE discussion_jobs SET status='running',debit=$2,attempts=attempts+1,
         lease_until=clock_timestamp()+interval '3 minutes',total=$3,included=$4,partial=$5
         WHERE id=$1",
        &event,
        &debit,
        snapshot.total,
        selected.len() as i32,
        partial
    );
    db.commit().await?;

    let call = budget.call("discussion", &snapshot.input, || V::Null).await;
    settle(pool, &debit, &call).await?;
    let mut db = pool.begin().await?;
    // Match cleanup's lock order. If it already closed an interrupted run,
    // only settlement above can still change it.
    if run!(
        db,
        "SELECT id FROM usage_ledger WHERE id=$1 AND run_status='running' FOR UPDATE",
        &debit
    ) == 0
    {
        return Ok(true);
    }
    // A delayed response can settle only its own debit. It must never put an
    // old summary back on a changed thread, even if the same quotes still exist.
    let current = run!(
        db,
        "SELECT id FROM discussion_jobs WHERE id=$1 AND debit=$2
         AND status='running' AND lease_until>clock_timestamp() FOR UPDATE",
        &event,
        &debit
    ) == 1;
    let valid = current
        && match verify(&mut db, "curator", None, &[]).await {
            Ok(()) => thread(&mut db, &item).await?.as_ref() == Some(&snapshot),
            Err(e) if e.status == 403 => false,
            Err(e) => return Err(e),
        };
    let unknown = budget.unknown(&call);
    let blocks = call
        .result
        .as_ref()
        .and_then(|output| discussion::validate(&snapshot.input, output).ok());
    if !valid {
        if current {
            run!(
                db,
                "UPDATE discussion_jobs SET status='failed',lease_until=NULL WHERE id=$1",
                &event
            );
        }
        finish(&mut db, &debit, "discarded", Some("discussion_changed")).await?;
    } else if let Some(blocks) = blocks.filter(|_| !unknown) {
        run!(
            db,
            "UPDATE discussion_jobs SET status='done',blocks=$2,lease_until=NULL WHERE id=$1",
            &event,
            blocks
        );
        finish(&mut db, &debit, "succeeded", None).await?;
    } else {
        // Avoid automatically repeating a billed call, including requests with
        // unknown usage. A later comment creates a new, independently billed job.
        let code = call.failure.unwrap_or(if unknown {
            "missing_usage"
        } else {
            "output_rejected"
        });
        run!(
            db,
            "UPDATE discussion_jobs SET status=$2,lease_until=NULL WHERE id=$1",
            &event,
            if unknown { "uncertain" } else { "failed" }
        );
        finish(&mut db, &debit, "failed", Some(code)).await?;
    }
    db.commit().await?;
    Ok(true)
}
