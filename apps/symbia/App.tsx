import { cleanup, ErrorBoundary, mount, platform, safeArea, Text, View } from 'nsh'
import { currentWindow } from 'nsh/desktop'
import { Head } from 'nsh/web'
import { createContext, type Context } from './core'
import { DeviceBridge } from './device'
import { Onboarding } from './preferences/welcome'
import { Inbox } from './inbox/index'
import { Ask, Browse, Info, Login } from './community'
import { Header, Results } from './navigation'
import { Space, Author, People } from './space/index'
import { Tasks, Admin } from './governance/index'
import { Settings } from './preferences/index'
import { Connect } from './connect/index'
import { Reader } from './reader/index'
import { Feed } from './feed'
import { color, Status } from './ui'

import { Composer } from './composer/index'

function Page(props:{ctx:Context}) {
  const {ctx} = props
  const {path} = ctx.page()
  const [route,query=''] = path.split('?')
  const [,name,encoded=''] = route.split('/')
  const arg = decodeURIComponent(encoded)
  if (name==='login' || (!ctx.state()?.user && ['me','settings','onboarding','ask','new','edit','draft','people','notifications'].includes(name))) return <Login ctx={ctx}/>
  if (name==='onboarding') return <Onboarding ctx={ctx}/>
  if (name==='about' || name==='privacy') return <Info ctx={ctx} privacy={name==='privacy'}/>
  if (name==='ask') return <Ask ctx={ctx}/>
  if (name==='notifications') return <Inbox ctx={ctx}/>
  if (name==='browse') return <Browse ctx={ctx} tab={arg || 'questions'}/>
  if (['new','edit','draft'].includes(name)) return <Composer ctx={ctx} path={path}/>
  if (path==='/') return <Feed ctx={ctx}/>
  if (name==='read' && arg) return <Reader ctx={ctx} id={arg} query={query}/>
  if (name==='me') return <Space ctx={ctx} tab={arg || 'posts'}/>
  if (name==='u') return <Author ctx={ctx} id={arg}/>
  if (name==='people') return <People ctx={ctx} tab={arg}/>
  if (name==='tasks') return <Tasks ctx={ctx}/>
  if (name==='admin') return <Admin ctx={ctx}/>
  if (name==='settings') return <Settings ctx={ctx} section={arg || 'profile'}/>
  if (name==='connect') return <Connect ctx={ctx} id={arg}/>
  if (name==='search') return <Results ctx={ctx}/>
  return <Status text="找不到这个页面" label="返回社区" action={()=>ctx.go('/')}/>
}

function App() {
  if (platform.os==='windows') currentWindow().set({title:'Symbia · 共栖社区',minSize:{width:360,height:480}})
  const ctx = createContext()
  void ctx.refresh()
  const update = setInterval(()=>{
    if (ctx.page().path==='/' && !ctx.menu()) void ctx.refresh()
    else void ctx.pollInbox()
  },30000)
  cleanup(()=>clearInterval(update))
  return <View style={{flex:1,backgroundColor:color.surface,paddingTop:safeArea().top,paddingBottom:safeArea().bottom,
      paddingLeft:safeArea().left,paddingRight:safeArea().right}}>
    <Head title="共栖社区 · Symbia" lang="zh-CN"/>
    <If when={ctx.bridge()}><DeviceBridge job={ctx.bridge()!}/></If>
    <If when={ctx.state()} else={<Status text={ctx.problem() || '正在加载社区…'} action={ctx.problem() ? ctx.refresh : undefined}/>}>
      <Header ctx={ctx}/>
      <Each of={[ctx.state()?.user?.id || '']}>{()=>
        <Each of={[ctx.page()]}>{entry=>
          <ErrorBoundary fallback={(error,reset)=>{
            console.warn('Page',entry().path.split('/')[1],String(error))
            return <Status text="暂时无法显示此页" action={reset}/>
          }}>
            <Page ctx={ctx}/>
          </ErrorBoundary>}
        </Each>}
      </Each>
    </If>
    <If when={ctx.message()}>
      <View style={{position:'absolute',alignSelf:'center',bottom:32,backgroundColor:color.ink,borderRadius:18,padding:15}}>
        <Text style={{color:'#ffffff',fontSize:14}}>{ctx.message()}</Text>
      </View>
    </If>
  </View>
}

mount(App)
