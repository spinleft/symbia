import { cleanup, Clipboard, computed, Image, openUrl, Scroll, signal, Text, View, windowSize, type JSX } from "nsh"
import { Input, Select } from "nsh/base"
import type { Context } from "../core"
import { guideUrl } from "../domain/connect-profile"
import { Icon, Status } from "../ui"
import { Action, body, card, dim, heading, hint, ink, inset, lavender, panel, primary, row, soft, title, wrap } from "../space/shared"
import { checkService, clients, instructions, loadCatalog, verifyClient, type Catalog, type Profile, type Stage } from "./service"
import { icons } from "./icons"
import banner from "./banner.svg"
import mark from "../icons/mark.svg"

type Setup = {ctx:Context, catalog:Catalog, client:Profile}
const muted = {...body,color:dim}
const between = {...wrap,justifyContent:"space-between"} as const
const button = {...row,justifyContent:"center",borderRadius:22,height:43,paddingHorizontal:16,cursor:"pointer"} as const
const compact = (ctx:Context) => ctx.width()<=700
const label = (profile:Profile) => profile.id==="vscode-copilot"?"VS Code / Copilot":profile.name

function Logo(p:{id:string,size:number}) {
  return <If when={icons[p.id]} else={<Icon name="brackets" size={p.size} color={primary}/>}>
    <Image src={icons[p.id]} style={{width:p.size,height:p.size,objectFit:"contain"}}/>
  </If>
}

function ClientMenu(p:Setup) {
  const {ctx,catalog,client} = p
  const mobile = () => ctx.width()<=920
  const query = signal("")
  const profiles = computed(() => clients(catalog.profiles,query()))
  const all = clients(catalog.profiles,"")
  function select(id?:string|null) {
    if(id && id!==client.id && all.some(profile=>profile.id===id))ctx.go("/connect/"+id)
  }
  return <View style={mobile()?{gap:12}:{...panel,width:Math.max(248,Math.min(274,ctx.width()*.22)),padding:14,
        position:"sticky",top:0,maxHeight:Math.max(280,windowSize().height-115)}}>
    <View style={row}>
      <View role="button" onPress={()=>ctx.back()} accessibilityLabel="返回" style={{padding:8,cursor:"pointer"}}>
        <Icon name="back" size={19} color={ink}/>
      </View>
      <Text style={{...heading,fontSize:mobile()?19:21}}>连接 Agent</Text>
    </View>
    <If when={mobile()} else={<View style={{gap:12,minHeight:0,flexShrink:1}}>
      <View style={{...row,backgroundColor:soft,paddingHorizontal:14,height:42,borderRadius:22}}
          focusWithinStyle={{borderColor:primary,borderWidth:1}}>
        <Icon name="search" size={18} color={dim}/>
        <Input accessibilityLabel="搜索客户端" placeholder="搜索客户端" value={query()} onChange={e=>query.set(e.value)}
          onSubmit={()=>select(profiles()[0]?.id)} style={{fontSize:14,color:ink,flex:1,height:40}}/>
      </View>
      <Scroll style={{minHeight:0,flexShrink:1}} contentStyle={{gap:2,padding:3}}>
        <If when={!profiles().length}><Text style={{...hint,textAlign:"center"}}>没有匹配的客户端</Text></If>
        <Each of={profiles()}>{profile =>
          <View role="button" accessibilityLabel={profile().name} accessibilityState={{selected:client.id===profile().id}}
            style={{...row,backgroundColor:profile().id===client.id?lavender:"transparent",height:45,paddingHorizontal:15,
              borderRadius:23,cursor:"pointer",gap:12}} hoverStyle={{backgroundColor:"#eeeafe"}} onPress={()=>select(profile().id)}>
            <Logo id={profile().id} size={23}/>
            <Text style={{fontWeight:profile().id===client.id?620:520,fontSize:14,
              color:profile().id===client.id?"#342467":ink}}>{label(profile())}</Text>
          </View>}
        </Each>
      </Scroll>
    </View>}>
      <Select searchable searchPlaceholder="搜索客户端" searchAccessibilityLabel="搜索客户端" accessibilityLabel="选择客户端"
        value={client.id} items={all.map(profile=>({value:profile.id,title:label(profile),keywords:[profile.id,profile.name]}))}
        onChange={e=>select(e.value)} popupStyle={{...card,padding:8,borderRadius:20}} itemStyle={{padding:12}}
        itemClass="rounded-xl selected:bg-[#e7e1ff] focus:bg-[#f0edff]" searchStyle={{...body,...inset,height:44,padding:10}}
        renderItem={item=><View style={row}><Logo id={item.value} size={22}/><Text style={body}>{item.title}</Text></View>}
        empty={<Text style={hint}>没有匹配的客户端</Text>}
        trigger={<View style={{...card,...row,height:46,paddingHorizontal:15}}>
          <Logo id={client.id} size={22}/><Text style={{...body,flex:1,fontWeight:580}}>{client.name}</Text>
          <Icon name="down" size={17} color={dim}/>
        </View>}/>
    </If>
  </View>
}

function Banner(p:Setup) {
  const small = () => compact(p.ctx)
  const tile = () => ({justifyContent:"center",alignItems:"center",width:small()?60:78,height:small()?60:78,
    borderRadius:small()?18:24,backgroundColor:"#fff",boxShadow:"0 0 0 6px #ffffff50, 0 6px 16px #4c379014"} as const)
  return <View style={{...row,justifyContent:"center",height:small()?112:144,backgroundColor:lavender,gap:0}}>
    <Image src={banner} style={{position:"absolute",width:"100%",height:"100%",objectFit:"cover"}}/>
    <View style={tile()}><Logo id={p.client.id} size={small()?38:47}/></View>
    <View style={{width:small()?85:140,alignItems:"center",justifyContent:"center"}}>
      <View style={{position:"absolute",width:"100%",borderTopWidth:2,borderStyle:"dotted",borderColor:"#9884ea"}}/>
      <View style={{backgroundColor:primary,borderRadius:24,padding:9,borderWidth:4,borderColor:"#f2edff"}}>
        <Icon name="link" color="#fff" size={small()?15:20}/>
      </View>
    </View>
    <View style={tile()}>
      <Image src={mark} style={{width:small()?40:54,height:small()?40:54,objectFit:"contain"}}/>
    </View>
  </View>
}

function Details(p:{title:string,children?:JSX.Element}) {
  const show = signal(false)
  return <View style={{borderTopWidth:1,borderColor:"#ebebf5",gap:6}}>
    <View onPress={()=>show.update(v=>!v)} role="button" accessibilityLabel={p.title}
        accessibilityState={{expanded:show()}} style={{...row,height:44,cursor:"pointer"}}>
      <Text style={{...body,flex:1,fontWeight:550,fontSize:14,color:show()?primary:"#444056"}}>{p.title}</Text>
      <View style={{rotate:show()?180:0}}><Icon name="down" size={17} color={dim}/></View>
    </View>
    <If when={show()}><View style={{gap:9,paddingBottom:10}}>{p.children}</View></If>
  </View>
}

async function copy(ctx:Context,text:string,note:string) {
  try {
    const status = await Clipboard.writeText(text)
    if(status!=="failed"){ctx.toast(status==="written"?note:"已请求复制，请检查剪贴板。");return}
  } catch {}
  ctx.toast("复制失败，请选择文字手动复制。")
}

function Snippet(p:{ctx:Context,value:string,label?:string}) {
  return <View style={{...inset,gap:5}}>
    <Scroll style={{maxHeight:310,flexShrink:1}}>
      <View selectable><Text style={{...body,color:"#36324a",fontSize:14}}>{p.value}</Text></View>
    </Scroll>
    <If when={p.label}>
      <View style={{alignItems:"flex-end"}}>
        <Action text={p.label!} icon="copy" active press={()=>copy(p.ctx,p.value,"已复制"+p.label!.slice(2))}/>
      </View>
    </If>
  </View>
}

async function launch(ctx:Context,url:string) {
  // The only non-HTTP links come from the typed installer generator.
  try { if((await openUrl(url)).opened)return } catch {}
  ctx.toast("暂时无法打开，请检查客户端是否安装，或使用手动配置。")
}

function Manual(p:Setup) {
  const {ctx,client,catalog} = p, release=catalog.release
  const url = catalog.origin+"/mcp", step=instructions(client,catalog.origin)
  const signed = !!release.signingKey && /^[a-f\d]{64}$/i.test(release.signingKey)
  function download(path:string) {return launch(ctx,ctx.url("/connect/"+path))}
  return <View style={{gap:10}}>
    <Text style={muted}>{step.command?"在终端运行这条命令，然后重载 "+client.name+"。":step.help}</Text>
    <If when={step.link}>
      <View style={{alignItems:"flex-start"}}>
        <Action icon="return" text={"在 "+client.name+" 中安装"} solid press={()=>launch(ctx,step.link!)}/>
      </View>
    </If>
    <If when={step.text}>
      <Snippet ctx={ctx} value={step.text!} label={step.command?"复制命令":"复制配置"}/>
      <If when={step.command}><Text style={hint}>{step.help}</Text></If>
    </If>
    <If when={step.text} else={<Snippet ctx={ctx} value={url} label="复制地址"/>}>
      <Details title="MCP 服务地址"><Snippet ctx={ctx} value={url} label="复制地址"/></Details>
    </If>
    <If when={(!step.text||step.command)&&client.config.trim()!==url}>
      <Details title={"配置文件 · "+client.file}>
        <Text style={muted}>{client.install}</Text>
        <Snippet ctx={ctx} value={client.config.trim()} label="复制配置"/>
      </Details>
    </If>
    <Details title="插件与技能">
      <Text style={title}>插件</Text><Text style={muted}>{client.pluginGuide}</Text>
      <Text style={title}>技能</Text><Text style={muted}>{client.skillGuide}</Text>
      <View style={wrap}>
        <Action text="下载接入包" icon="download" press={()=>download("kits/"+client.id+".zip")}/>
        <If when={client.id==="workbuddy"}>
          <Each of={[["recall","知识检索"],["capture","记录经验"],["contribute","拟写投稿"]]}>{item =>
            <Action text={item()[1]} icon="download" press={()=>download("skills/symbia-"+item()[0]+".zip")}/>}
          </Each>
        </If>
      </View>
    </Details>
    <Details title={"版本与校验 · v"+release.version}>
      <Text style={muted}>{release.notes}</Text>
      <Text style={muted}>{"下载后请核对 "+client.id+".zip 的 SHA-256。"}</Text>
      <Snippet ctx={ctx} value={client.sha256} label="复制校验值"/>
      <View style={wrap}>
        <Action text="下载发布清单" icon="download" press={()=>download("manifest.json")}/>
        <If when={signed}><Action text="下载清单签名" icon="download" press={()=>download("manifest.sig")}/></If>
      </View>
      <If when={signed} else={<Text style={hint}>本站未提供签名公钥。请通过可信渠道核对接入包，勿自动更新。</Text>}>
        <Text style={hint}>请先通过可信渠道核对并保存下方 Ed25519 公钥。更新前用已保存的公钥验证发布清单签名，再核对接入包。</Text>
        <Snippet ctx={ctx} value={release.signingKey!} label="复制公钥"/>
      </If>
    </Details>
    <View style={{alignItems:"flex-start"}}>
      <Action text="本地客户端与离线配置" icon="link" press={()=>launch(ctx,ctx.url("/connect#local"))}/>
    </View>
  </View>
}

let manualPreference = false
function SetupCard(p:Setup) {
  const {ctx,client,catalog} = p, manual = signal(manualPreference)
  const modes = ["快速接入","手动配置"]
  return <View style={card}>
    <Banner {...p}/>
    <View style={{padding:compact(ctx)?17:25,gap:13}}>
      <View style={between}>
        <Text style={{...heading,fontSize:compact(ctx)?19:23}}>{"连接 "+client.name}</Text>
        <View style={{...row,backgroundColor:soft,padding:3,borderRadius:26,gap:2}}>
          <Each of={modes}>{(mode,i)=>
            <View role="button" accessibilityLabel={mode()} accessibilityState={{selected:manual()===(i()===1)}}
                onPress={()=>{manualPreference=i()===1;manual.set(manualPreference)}}
                style={{...button,height:35,backgroundColor:manual()===(i()===1)?lavender:"transparent"}}>
              <Text style={{fontSize:14,fontWeight:560,color:manual()===(i()===1)?"#342467":dim}}>{mode()}</Text>
            </View>}
          </Each>
        </View>
      </View>
      <If when={["chatgpt","workbuddy"].includes(client.id) && catalog.origin.startsWith("http:")}>
        <Text style={{...body,color:"#a23920"}}>云端客户端需要可访问的 HTTPS 站点，无法连接此本机地址。</Text>
      </If>
      <If when={manual()} else={<View style={{gap:16}}>
        <Text style={muted}>{"把下面这句话发给 "+client.name+"，助手会从链接读取完整接入步骤。"}</Text>
        <Snippet ctx={ctx} value={client.prompt}/>
        <View style={wrap}>
          <Action text="复制接入提示词" icon="copy" solid
            press={()=>copy(ctx,client.prompt,"已复制，请粘贴到 "+client.name+" 的对话中。")}/>
          <Action text="查看完整指南" icon="link" press={()=>launch(ctx,guideUrl(catalog.origin,client.id))}/>
        </View>
        <Text style={hint}>助手无法打开链接时，可在「手动配置」中下载接入包，把其中的 INSTALL.txt 发给助手。</Text>
      </View>}>
        <Manual {...p}/>
      </If>
    </View>
  </View>
}

function Diagnostics(p:Setup) {
  const stages = signal<Stage[]>([]), note = signal("检查本站的 MCP 服务和授权入口，无需登录。"), busy=signal(false)
  const controller = new AbortController()
  cleanup(()=>controller.abort())
  async function run() {
    if(busy())return
    busy.set(true); stages.set([]); note.set("正在检查本站服务…")
    try {
      await checkService(p.catalog,controller.signal,stage => stages.update(old=>[...old.filter(s=>s.title!==stage.title),stage]))
      note.set("本站服务正常。请发送测试指令，确认客户端也能访问本站。")
    } catch(e:any) { if(!controller.signal.aborted) note.set(e.message) }
    finally { if(!controller.signal.aborted) busy.set(false) }
  }
  return <View style={{gap:10}}>
    <Text style={muted}>{note()}</Text>
    <Each of={stages()}>{stage =>
      <View style={between}>
        <Text style={hint}>{stage().title}</Text>
        <Text style={{...hint,color:stage().state==="failed"?"#ac283d":stage().state==="ok"?"#177654":dim}}>{stage().info}</Text>
      </View>}
    </Each>
    <View style={{alignItems:"flex-start"}}><Action text="开始自检" active disabled={busy()} icon="refresh" press={run}/></View>
  </View>
}

function Verify(p:Setup) {
  const text=signal(""), status=signal(""), busy=signal(false)
  let pending:AbortController|undefined
  cleanup(()=>{pending?.abort();pending=undefined})
  async function run() {
    if(pending)return
    pending=new AbortController()
    busy.set(true); status.set("正在准备验证…")
    try {
      await verifyClient(pending.signal, value=>{
        text.set(value)
        void copy(p.ctx,value,"测试指令已复制，请发给 "+p.client.name+"。")
      },()=>status.set("等待测试查询，请保持此页打开。指令在 3 分钟内有效。"))
      status.set("已收到测试查询。回执仅确认请求到达本站，无法验证客户端身份和账号权限。")
    } catch (err:any) { if(pending) status.set(pending.signal.aborted?"已取消验证。":err.message) }
    finally { if(pending){pending=undefined;text.set("");busy.set(false)} }
  }
  return <View style={panel}>
    <View style={row}><Icon name="pulse" size={20} color={primary}/><Text style={title}>验证连接</Text></View>
    <Text style={muted}>{"配置完成后，在 "+p.client.name+" 中开启新对话，发送测试指令。"}</Text>
    <View style={wrap}>
      <Action text="复制测试指令" icon="copy" active disabled={busy()} press={run}/>
      <If when={busy()}><Action text="取消验证" press={()=>pending?.abort()}/></If>
    </View>
    <If when={text()}><Snippet ctx={p.ctx} value={text()}/></If>
    <If when={status()}><Text style={hint}>{status()}</Text></If>
    <Details title="连接遇到问题？检查本站服务"><Diagnostics {...p}/></Details>
  </View>
}

export function Connect(props:{ctx:Context,id:string}) {
  const {ctx,id} = props
  const catalog = signal<Catalog>(), problem = signal("")
  const controller = new AbortController()
  cleanup(()=>controller.abort())
  async function load() {
    problem.set("")
    try {
      const result=await loadCatalog(ctx.state().mcpResource,controller.signal)
      if(!controller.signal.aborted) catalog.set(result)
    } catch(err:any) {
      if(!controller.signal.aborted) problem.set(err instanceof TypeError?"请检查本站接入服务。":err.message)
    }
  }
  load()
  const setup = () => {
    const data = catalog()!
    return {ctx,catalog:data,client:data.profiles.find(profile=>profile.id===id)||clients(data.profiles,"")[0]}
  }
  const mobile = () => ctx.width()<=920
  return <If when={catalog()} else={<Status text={problem()||"正在读取接入配置…"} action={problem()?load:undefined}/>}>
    <Scroll style={{flex:1}} contentStyle={{alignItems:"center",paddingHorizontal:mobile()?12:24,paddingTop:6,paddingBottom:30}}>
      <View style={{width:"100%",maxWidth:mobile()?740:1090,flexDirection:mobile()?"column":"row",
          alignItems:mobile()?"stretch":"flex-start",gap:mobile()?16:27}}>
        <ClientMenu {...setup()}/>
        <View style={{flex:mobile()?"none":1,minWidth:0,gap:compact(ctx)?14:18}}>
          <SetupCard {...setup()}/>
          <Verify {...setup()}/>
          <View role="button" accessibilityLabel="管理授权" style={{...panel,...between,cursor:"pointer"}}
              onPress={()=>ctx.go("/settings/agent")} hoverStyle={{borderColor:lavender}}>
            <View style={{gap:9,flexGrow:1,flexShrink:1,minWidth:200}}>
              <View style={row}><Icon name="lock" size={19} color={primary}/><Text style={title}>助手授权</Text></View>
              <Text style={muted}>支持 OAuth 的助手会在接入时申请读写私密经验和提交待审草稿的权限。请按需勾选，拒绝后仍可搜索公开帖子。</Text>
            </View>
            <View style={row}><Text style={{...hint,color:primary}}>管理授权</Text><Icon name="arrow" size={16} color={primary}/></View>
          </View>
        </View>
      </View>
    </Scroll>
  </If>
}
