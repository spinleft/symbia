# opensymbia.com 上线手册

适用腾讯云 Lighthouse 新加坡、Ubuntu Server 24.04 LTS x86_64、2 核 4 GB。首次安装使用全新 PostgreSQL 17 卷。旧版数据库没有直接升级路径，先保留 Neon 与原站，不要把旧库导入生产卷。切换前确认是否需要单独迁移历史内容。

## 1. 把完整版本发布到 GHCR

现有 `.github/workflows/rust.yml` 在 main 推送或 Actions → Symbia → Run workflow 选择 main 时运行。PR 只测试。服务端、Windows 和 Android 原生打包检查、容器验收全部通过后才发布。镜像由 Linux AMD64 runner 构建，验收后的同一份镜像通过一天有效的 Actions artifact 交给 publish。只给 publish 作业 packages:write。无需在 GitHub 存服务器 SSH 密钥、数据库密码或 GHCR 写入 PAT。

在 Windows 仓库根目录先执行下面的检查。有其他开发改动时，先把准备上线的完整代码及新增源文件单独审查并提交，尤其是当前 Rust 工作区和迁移清单。不要把 .env 或生产凭据加入版本控制。工作流中已有的改动也要审查。若 main 有保护规则，改用分支和 PR 合并。

```powershell
git status --short
git diff -- .github/workflows/rust.yml
git add -- .github/workflows/rust.yml deploy docs/deployment/tencent.md
git diff --cached --stat
git diff --cached --check
git commit -m "Publish tested Symbia images and deploy via Compose"
git push origin main
```

查看 [运行记录](https://github.com/spinleft/symbia/actions/workflows/rust.yml)。首次发布等待 publish 成功，在日志核对 `ghcr.io/spinleft/symbia:sha-完整提交号` 与 `:stable`。只有尚处于 main 顶端的提交才更新 stable。若报 permission_denied，检查仓库允许 Actions 发布包，以及已有同名包 Package settings → Manage Actions access 对 spinleft/symbia 授予 Write。保护 main，对工作流变更进行审查，限制包写权限，拥有 stable 写权限的人可以改变线上代码。

## 2. 初始化新服务器

腾讯云防火墙仅给管理 IP 放行 TCP 22，对公网放行 TCP 80、443。勿开放 3000 和 5432。Cloudflare 的 opensymbia.com 区域添加 A 记录，名称 @，值为服务器公网 IPv4。先使用仅 DNS，检查有无冲突记录及失效 AAAA。若已有线上流量，等第 4 步本机验收通过后才切 DNS。

SSH 登录后执行 `sudo -i`，下文均使用 root。只在新装 Ubuntu 24.04 上执行。已装 Docker 的主机先核实版本，跳过重复安装。使用近期 Docker Compose 插件（建议 v2.24.4 或更高，需支持 !reset 和 --wait）。

```bash
apt-get update
apt-get install -y ca-certificates curl git openssl caddy
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
docker compose version
```

## 3. 拉取发布版，配置一次性凭据

GitHub 公开仓库的包仍可能是私有的。公开包可以匿名拉取。私有包使用有包读取权限的账号，生成仅含 read:packages 的 classic PAT。执行 `docker login ghcr.io -u spinleft`，在密码提示处粘贴令牌。凭据保存在 root 的 Docker 配置，限制访问并在令牌过期前轮换。无需发给他人。

```bash
docker pull ghcr.io/spinleft/symbia:stable
rev=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' ghcr.io/spinleft/symbia:stable)
echo "$rev"
```

与 Actions 成功发布的 40 位提交号对照，一致后再执行。不要直接运行未经审查的远端脚本。

```bash
git clone https://github.com/spinleft/symbia.git /root/symbia-release
cd /root/symbia-release
git checkout --detach "$rev" && bash deploy/test-update.sh && bash deploy/install.sh
nano /etc/symbia/instance.env
```

安装脚本复制运行文件到 /opt/symbia，生成数据库密码和加密密钥，不覆盖已有环境文件。单独加密保管该文件，勿在更新时重新生成密钥。默认模型预算为零。保持 TRUST_PROXY=off，直至确认代理信任边界。个人 GitHub 账号在 [OAuth Apps](https://github.com/settings/developers) 为生产站新建 OAuth App：

- Homepage URL 填 `https://opensymbia.com`
- Authorization callback URL 填 `https://opensymbia.com/api/v1/auth/github/callback`
- 写入 GITHUB_CLIENT_ID、GITHUB_CLIENT_SECRET 和 ADMIN_GITHUB_ID。最后一项是首次登录前设置的数字 ID，可通过 `curl -fsS https://api.github.com/users/spinleft` 查看顶层 id。
- 确认 SITE_URL=https://opensymbia.com，无末尾斜杠。POSTGRES_PASSWORD 仅用于初始化新卷，修改文件不会替现有数据库改密码。

启用社区模型时，在同一环境文件中填写 `PUBLIC_LLM_BASE_URL`、`PUBLIC_LLM_MODEL` 和 `PUBLIC_LLM_API_KEY`，并核对[公共预算配置](README.md#controls-for-graph-maintenance-and-discussion-summaries)。默认使用 Token 计量，月总额和问答额度都为零。若只想解除问答子额度，可设置 `PUBLIC_ANSWER_BUDGET_TOKENS=unlimited`，同时为 `PUBLIC_BUDGET_TOKENS` 保留有限的月总额。美元模式使用 `PUBLIC_BUDGET_UNIT=usd` 和对应的 `_USD` 变量。

将月总额设为 `unlimited` 时，未单独配置的每日和后台任务额度也会变为无限。请先核对作者、讨论总结等分项限额和上游费用上限。问答仍须单独开启。每次调用仍需预留并结算用量，`PUBLIC_RESERVATION_TOKENS` 或 `PUBLIC_RESERVATION_USD` 必须使用有限数值。服务启动后，可在管理页的「AI 运行」中核对实际生效的上限。

## 4. 验收后再启用自动更新

```bash
systemctl start symbia-update.service
journalctl -u symbia-update.service -n 40 --no-pager
curl -fsS http://127.0.0.1:3000/healthz
cat /var/lib/symbia/current
```

应看到 Healthy、HTTP 成功和 ghcr.io/spinleft/symbia@sha256 摘要。若失败先排查，勿继续切流量。首次服务启动会拉取 PostgreSQL 并初始化数据库。以下 Caddy 配置用于空白主机，已有其他网站时仅合并相应站点段。

```bash
caddy validate --config /opt/symbia/deploy/Caddyfile --adapter caddyfile
cp -n /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-symbia
install -m 644 /opt/symbia/deploy/Caddyfile /etc/caddy/Caddyfile
systemctl enable --now caddy
systemctl reload caddy
curl -fsS --retry 6 --retry-delay 5 --retry-all-errors https://opensymbia.com/healthz
```

证书就绪后可启用 Cloudflare 代理并设 SSL/TLS 为 Full (strict)，不要对 API、登录、MCP 或个性化 HTML 设置全站缓存。复测 HTTPS，打开 /new 和 /connect，用管理员账号完成 GitHub 登录。确认无误再执行：

```bash
systemctl enable --now symbia-update.timer
systemctl list-timers symbia-update.timer
```

之后每次 main 发布成功，服务器约每 5 分钟检查 stable。未变更不重启。普通更新先备份，再仅替换 web，单机切换会短暂中断。数据库不自动升级。下次发布后对照 Actions 中 stable 的摘要与 current 文件验证真正上线。CI 成功仅表示镜像发布成功。

## 4.1 Agent 发布签名

`deploy/install.sh` 已在初装时将随机的 `ENCRYPTION_KEY` 保存到 `/etc/symbia/instance.env`。使用这份配置的现有站点，更新到支持自动签名的 Web 镜像后直接生效。无需重跑安装脚本、添加挂载或迁移数据库。若已挂载独立签名文件，服务会优先使用它。

自动模式下，保留原主密钥和对外站点地址即可在重建容器、迁移主机或启动其他副本时恢复同一把签名密钥。请单独加密备份环境文件。更换主密钥或站点来源（协议、域名、有效端口）会改变公钥，需按[换钥流程](../protocol/agent-updates.md#站点管理员)通知用户重新核验。不要重新生成主密钥来修复签名问题，这也会影响已加密的连接凭据。

更新后可在服务器查看清单中的 `signingKey` 并检查签名端点。通过独立可信渠道发布核实过的公钥，方便客户端首次固定信任。

```bash
curl -fsS http://127.0.0.1:3000/connect/manifest.json | grep '"signingKey"'
curl -fsS https://opensymbia.com/connect/manifest.sig
```

若 `signingKey` 为 `null` 且签名返回 404，先确认新镜像已生效，再检查 Web 是否收到原有的非空主密钥。不要把密钥值写入日志。若本机有签名但外网仍返回 404，检查代理、缓存和多副本配置。

## 4.2 从 004 或 012 至 016 升级到 017

本版涉及 Compose 和数据库迁移指纹变化。已有 012 的站点需依次应用 [013 原生会话](../../crates/postgres/migrations/013_native_sessions.sql)、[014 讨论总结](../../crates/postgres/migrations/014_discussion.sql)、[015 知识来源](../../crates/postgres/migrations/015_knowledge_origins.sql)、[016 个人无限配额](../../crates/postgres/migrations/016_personal_unlimited.sql) 和 [017 单一个人经验库](../../crates/postgres/migrations/017_personal_library.sql)。已有 013 至 016 的站点只应用剩余迁移。015 保留原有个人授权，不补扫旧资料。016 保留已有数字、停用状态和 OAuth 空值，不自动解除任何上限。常规更新器会在迁移指纹变更时停止，请保留检查。部署前核对[功能核查及待办](../verification/nsh-feature-audit.md)。

017 按账号合并旧空间。升级前在副本中按账号统计 `experiences` 中 `space <> 'personal'` 的记录。逐一核对合并后的总数与去重差额，原个人经验编号和项目引用应保留。旧非个人库令牌、OAuth 凭据和授权码失效。有旧经验并入的账号还会撤销原个人库读取凭据和知识自动整理授权。迁移不触发扫描。通知受影响的成员在核对资料范围后按需重新授权。

1. 核对当前摘要、运行镜像和数据库迁移前缀。核对新镜像的提交号、迁移目录、Compose 和签名覆盖文件指纹，保存原运行配置与镜像。保留站点域名、加密密钥、签名设置、数据库密码、模型预算及运营方的自动化设置。
2. 暂停更新计时器，持有更新锁，停止所有写入进程。使用 `pg_dump -Fc` 备份，在同一实例的独立空库验证 `pg_restore --exit-on-error`。原库和备份均保留。副本含私有资料，仅允许本机受限访问。
3. 将新镜像仅指向副本，关闭 `PUBLIC_WORKER` 和 `PERSONAL_AUTOMATION`，不开演示模式。检查全部迁移到 017、实例标识、业务记录数、首页、编辑器、健康、状态接口及 Agent 签名。检查 `discussion_jobs` 中已有讨论的数量，恢复后台任务前核对[讨论额度与发送范围](README.md#community-worker)及[个人自动化授权](README.md#personal-automation)。失败时恢复旧服务和原配置。
4. 确认副本无连接并仍保持停写，保存原库至单独库名，将验证过的副本切到原生产库名。用匹配的 Compose、原项目名和线上环境文件启动新镜像。开放写入前若失败，成对恢复原库名、旧配置与旧镜像。
5. 核验后记录 `previous` 和 `current` 摘要，恢复原有后台任务和更新策略，复查外网与日志。开放写入后回退前先保全新增数据，禁止把旧镜像直接指向 017 数据库。分发新客户端前进行[原生登录验收](rust.md#原生登录验收)。

## 5. 日常管理与恢复

在 root 会话定义快捷命令。若首次安装未完成，使用 pending 代替 current。禁止执行 down -v 或清理生产卷。

```bash
cd /opt/symbia
stack() {
  local overlays=()
  if grep -Eq '^[[:space:]]*SYMBIA_RELEASE_KEY_PATH[[:space:]]*=' /etc/symbia/instance.env; then
    overlays=(-f compose.agent-updates.yaml)
  fi
  SYMBIA_IMAGE="$(cat /var/lib/symbia/current 2>/dev/null || cat /var/lib/symbia/pending)" \
    docker compose -p opensymbia --env-file /etc/symbia/instance.env \
    -f compose.yaml -f deploy/production.yaml "${overlays[@]}" "$@"
}
stack ps
stack logs --tail 80 web
journalctl -u symbia-update.service -n 60 --no-pager
df -h /
docker system df
```

- 立即检查更新用 `systemctl start symbia-update.service`。只改了环境变量时，先暂停计时器，在服务空闲时执行 `stack up -d --no-build --pull never --no-deps --wait --force-recreate web`，验收后恢复计时器。
- 暂停用 `systemctl stop symbia-update.timer`，确认 service 已结束。回退上一个健康版本用 `bash deploy/update.sh rollback`，需已有 previous 和本地镜像。手动指定已审查版本用 `bash deploy/update.sh apply ghcr.io/spinleft/symbia@sha256:完整摘要`。两者均会暂停自动更新。先修复或撤回错误的 stable，再恢复。
- 健康检查失败会写 paused，有上一版时尝试自动回退。首次安装失败没有可回退版本，修正配置后可执行 `bash deploy/update.sh apply "$(cat /var/lib/symbia/pending)"`。恢复更新用 `rm -f /var/lib/symbia/paused && systemctl enable --now symbia-update.timer && systemctl start symbia-update.service`。
- Compose 指纹变化时，核对发布提交中的 compose.yaml、deploy/production.yaml 和环境变量，保留旧文件，停止计时器后手动同步匹配文件并重新验收。迁移目录变化会阻止自动与手动脚本升级。应在隔离的测试库验证迁移和恢复，再制定专门升级方案。不要直接删状态文件跳过检查。
- 更新前的 pg_dump 位于 /var/lib/symbia/backups，仅为本地快照。回退镜像不会撤销数据写入。另设每日异地备份，定期在新库验证恢复，监控空间并在确认备份可用后清理旧快照和无用镜像。保留 current、previous 对应镜像，避免盲目 prune。

参考 [Docker Ubuntu](https://docs.docker.com/engine/install/ubuntu/)、[GHCR](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)、[项目部署约束](README.md)。
