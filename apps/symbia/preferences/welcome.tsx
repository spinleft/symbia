import {Scroll, signal, Text, View} from 'nsh'
import {routePath, type Context} from '../core'
import {Icon, Status} from '../ui'
import {Action, heading, hint, panel, primary, row, title} from '../space/shared'
import {note} from './forms'
import {Experience} from './index'
import {Profile} from './profile'

const steps=['认识一下你','保存个人经验','在助手中使用共栖']
export function Onboarding(props:{ctx:Context,destination?:string}) {
  const {ctx}=props
  const step=signal(0)
  const destination=routePath(props.destination || '/')
  const exit=()=>ctx.go(destination)
  return <If when={ctx.state()?.user} else={
    <Status text="请先登录共栖社区。" action={()=>ctx.go('/login')} label="登录"/>
  }>
    <Each of={[step()]}>{index=>
      <Scroll style={{flex:1}} contentStyle={{alignItems:'center',paddingHorizontal:ctx.width()<700?12:28,paddingBottom:44}}>
        <View style={{width:'100%',maxWidth:700,gap:15}}>
          <View style={row}>
            <If when={index()>0}>
              <View role="button" accessibilityLabel="上一步" onPress={()=>step.update(s=>Math.max(0,s-1))} style={{padding:8}}>
                <Icon name="back"/>
              </View>
            </If>
            <Text style={{...heading,flex:1,fontSize:ctx.width()<700?18:21}}>{steps[index()]}</Text>
            <Action text="跳过引导" press={exit}/>
          </View>
          <View style={{...row,gap:7}} accessibilityLabel={'首次使用，第 '+(index()+1)+' 步，共 3 步'}>
            <Each of={steps}>{(_,i)=>
              <View style={{height:5,flex:1,borderRadius:4,backgroundColor:i()<=index()?primary:'#dedbf1'}}/>
            }</Each>
          </View>
          <If when={index()===0}>
            <Text style={note}>下面的资料会在公开主页上展示，之后也可以在设置中修改。</Text>
            <Profile ctx={ctx} next={()=>step.set(1)}/>
          </If>
          <If when={index()===1}>
            <Text style={note}>个人经验默认仅自己可见。授权自动整理后，Agent 可以从经验、收藏和帖子中提取命题，放入「我的知识」。</Text>
            <Experience ctx={ctx} next={()=>step.set(2)}/>
          </If>
          <If when={index()===2}>
            <View style={{...panel,alignItems:'center',paddingVertical:28,gap:18}}>
              <View style={row}><Icon name="agent" color={primary}/><Text style={title}>连接 Agent</Text></View>
              <Text style={{...note,textAlign:'center'}}>连接后，可以让助手搜索社区帖子。读取个人经验、提交草稿等操作需要另行授权。</Text>
              <Action active text="查看接入方法" icon="arrow" press={()=>ctx.go('/connect')}/>
              <Text style={{...hint,textAlign:'center'}}>也可以稍后再连接。浏览和发帖都不需要配置模型。</Text>
              <Action solid text={destination==='/'?'进入社区':'返回原页面'} press={exit}/>
            </View>
          </If>
        </View>
      </Scroll>
    }</Each>
  </If>
}
