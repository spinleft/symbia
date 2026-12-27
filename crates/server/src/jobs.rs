use super::*;
#[cfg(test)]
mod tests;
use symbia_inference as official;
use tokio::{
    sync::{Notify, watch},
    task::JoinHandle,
};

#[derive(PartialEq, Eq, Clone, Copy)]
pub enum Mode {
    Off,
    Wake,
    Resident,
}
impl Mode {
    pub fn read(name: &str, default: Self) -> anyhow::Result<Self> {
        Ok(match env::var(name).unwrap_or_default().trim() {
            "" => default,
            "off" => Self::Off,
            "wake" => Self::Wake,
            "resident" => Self::Resident,
            _ => bail!("Invalid {name} mode"),
        })
    }
}
#[derive(Default, Clone)]
pub struct Wake(pub Arc<Notify>, pub Arc<Notify>);
impl Wake {
    pub fn both(&self) {
        self.0.notify_one();
        self.1.notify_one();
    }
}
pub struct Jobs {
    stop: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
}

async fn graph_step(site: &Site) -> Result<bool> {
    if sqlx::query_scalar::<_, bool>("SELECT refresh_evidence_batch()")
        .fetch_one(&site.pool)
        .await?
    {
        return Ok(true);
    }
    if let Some(posts) = site.local_analysis.as_ref() {
        // Always settle both local post calls before starting more work.
        let step = || official::step_with_posts(&site.pool, &site.budget, Some(posts));
        let (a, b) = tokio::join!(step(), step());
        Ok(a? | b?)
    } else {
        official::step(&site.pool, &site.budget).await
    }
}

async fn sweep(site: &Site, personal: bool, stop: &watch::Receiver<bool>) -> Result<bool> {
    if !personal {
        symbia_app::proposals::expire(&mut *site.pool.acquire().await?).await?;
        official::cleanup(&site.pool).await?;
    }
    for index in 0..32 {
        if *stop.borrow() {
            return Ok(false);
        }
        let next = if personal {
            // Alternate the first queue so a burst of new posts cannot starve
            // other authorized personal work, or vice versa.
            let knowledge = home_knowledge::step(site);
            let scheduled = symbia_personal::step(&site.pool, &site.auth, site.demo);
            if index % 2 == 0 {
                let handled = knowledge.await?;
                handled || scheduled.await?
            } else {
                let handled = scheduled.await?;
                handled || knowledge.await?
            }
        } else {
            // Give discussions regular service even during a graph backfill,
            // while letting either queue use otherwise idle turns.
            let discussion = official::step_discussion(&site.pool, site.discussion_budget());
            if index % 4 == 0 {
                let handled = discussion.await?;
                handled || graph_step(site).await?
            } else {
                let handled = graph_step(site).await?;
                handled || discussion.await?
            }
        };
        if !next {
            return Ok(false);
        }
    }
    Ok(true)
}
async fn delay(site: &Site, personal: bool, mode: Mode, more: bool) -> Duration {
    if more {
        return Duration::from_millis(250);
    }
    let idle = if mode == Mode::Resident
        || (!personal && (site.local_analysis.is_some() || site.local_discussion.is_some()))
    {
        Duration::from_secs(30)
    } else {
        Duration::from_secs(86400)
    };
    if personal {
        // On restart a running job may still own its lease. Wake once it
        // expires, even if no other user visits this instance.
        let seconds = sqlx::query_scalar::<_, Option<f64>>(
            "SELECT extract(epoch FROM least(
                (SELECT min(lease_until) FROM knowledge_jobs WHERE status='running'),
                (SELECT min(resume_at) FROM knowledge_rules WHERE resume_at>now())
             )-clock_timestamp())::float8",
        )
        .fetch_one(&site.pool)
        .await
        .ok()
        .flatten();
        return seconds.map_or(idle, |s| {
            Duration::from_secs_f64(s.clamp(1., 86400.)).min(idle)
        });
    }
    if !site.budget.ready() {
        return idle;
    }
    let seconds = official::next_pending_seconds(&site.pool)
        .await
        .ok()
        .flatten();
    let graph_delay = match seconds {
        Some(n) if n > 0. => Duration::from_secs_f64(n.clamp(0.25, 86400.)).min(idle),
        // Limits can be exhausted. A burst must not poll or replay a paid call.
        _ => idle,
    };
    if site.discussion_budget().discussion_enabled()
        && let Ok(Some(n)) = official::next_discussion_seconds(&site.pool).await
    {
        return Duration::from_secs_f64(n.clamp(0.25, 86400.)).min(graph_delay);
    }
    graph_delay
}
impl Jobs {
    pub fn signal(&self) -> watch::Sender<bool> {
        self.stop.clone()
    }
    pub fn start(site: &Site, public: Mode, personal: Mode) -> Self {
        let (stop, rx) = watch::channel(false);
        let mut tasks = vec![];
        for (is_personal, mode, wake) in [
            (false, public, site.wake.0.clone()),
            (true, personal, site.wake.1.clone()),
        ] {
            if site.readonly || mode == Mode::Off {
                continue;
            }
            let site = site.clone();
            let mut rx = rx.clone();
            tasks.push(tokio::spawn(async move{
                loop{
                    if *rx.borrow(){break}
                    let more=sweep(&site,is_personal,&rx).await.unwrap_or_else(|e|{eprintln!("Worker sweep failed ({})",e.status);false});
                    if *rx.borrow(){break}
                    let timeout=delay(&site,is_personal,mode,more).await;
                    tokio::select!{_=wake.notified()=>(),_=tokio::time::sleep(timeout)=>(),_=rx.changed()=>break}
                }
            }));
        }
        Self { stop, tasks }
    }
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        for job in self.tasks {
            if job.await.is_err() {
                eprintln!("Worker interrupted")
            }
        }
    }
}
pub async fn once(site: &Site) -> Result<()> {
    let (tx, rx) = watch::channel(false);
    let drain = async {
        while !*rx.borrow() && sweep(site, false, &rx).await? {}
        Ok(())
    };
    tokio::pin!(drain);
    tokio::select! {
        result = &mut drain=>result,
        _ = shutdown()=>{
            tx.send_replace(true);
            // Never drop a future while it is settling a paid call.
            drain.await
        }
    }
}
