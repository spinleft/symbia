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

async fn sweep(site: &Site, personal: bool, stop: &watch::Receiver<bool>) -> Result<bool> {
    if !personal {
        symbia_app::proposals::expire(&mut *site.pool.acquire().await?).await?;
        official::cleanup(&site.pool).await?;
    }
    for _ in 0..32 {
        if *stop.borrow() {
            return Ok(false);
        }
        let next = if personal {
            symbia_personal::step(&site.pool, &site.auth, site.demo).await?
        } else {
            sqlx::query_scalar::<_, bool>("SELECT refresh_evidence_batch()")
                .fetch_one(&site.pool)
                .await?
                || official::step(&site.pool, &site.budget).await?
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
    let idle = if mode == Mode::Resident {
        Duration::from_secs(30)
    } else {
        Duration::from_secs(86400)
    };
    if personal || !site.budget.ready() {
        return idle;
    }
    let seconds = official::next_pending_seconds(&site.pool)
        .await
        .ok()
        .flatten();
    match seconds {
        Some(n) if n > 0. => Duration::from_secs_f64(n.clamp(0.25, 86400.)).min(idle),
        // Limits can be exhausted. A burst must not poll or replay a paid call.
        _ => idle,
    }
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
