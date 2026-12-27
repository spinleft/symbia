use crate::Site;
fn esc(x: &str) -> String {
    x.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn consent(site: &Site) -> String {
    format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>助手授权 · 共栖</title>
<link rel="icon" href="/mark.svg"><link rel="stylesheet" href="/connect/consent.css"></head><body>
<main class="consent-page" data-issuer="{}/oauth"><header><a href="/" class="brand"><img src="/mark.svg" alt="">Symbia</a><a href="/#/settings/agent" target="_blank" rel="noreferrer">管理授权</a></header>
<div class="consent-box">
<h1>助手授权</h1><p class="consent-notice" id="notice" role="status">正在检查登录状态和请求有效期…</p>
<noscript>授权需要浏览器脚本。未授予任何权限。</noscript>
<section hidden id="details"></section>
<p id="login" hidden>保留此页，在新标签页登录后回到这里重新检查。<a href="/#/login" target="_blank" rel="noreferrer">在新标签页登录</a><button id="retry">登录后重新检查</button></p>
</div></main><script type="module" src="/connect/consent.js"></script></body></html>"#,
        esc(&site.origin)
    )
}
