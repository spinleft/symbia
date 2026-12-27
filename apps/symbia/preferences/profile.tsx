import {cleanup, Image, Picker, resource, signal, Text, View, type PickedImage} from 'nsh'
import type {Context} from '../core'
import {Avatar, Icon} from '../ui'
import {Action, Empty, authorPath, card, hint, ink, primary, row, session, wrap} from '../space/shared'
import landscape from '../space/landscape.svg'
import {edge, Field} from './forms'
import {Crop, Photo} from './crop'

type Member = {id:string, name:string, bio?:string, avatar?:string}
type Draft = {id:string, name:string, bio:string, avatar?:string|null}
const drafts = new WeakMap<Context,Draft>()
export function forgetProfile(ctx:Context) { drafts.delete(ctx) }

function ProfileFields(props:{ctx:Context,member:Member,next?:()=>void}) {
  const {ctx,member,next}=props
  const owner = member.id
  const active = session(ctx)
  const current = signal(member)
  const draft = next ? undefined : drafts.get(ctx)
  const initial = draft?.id===owner ? draft : undefined
  const name = signal(initial?.name ?? member.name ?? owner)
  const bio = signal(initial?.bio ?? member.bio ?? '')
  const avatar = signal<string|null|undefined>(initial?.avatar)
  const picked = signal<PickedImage|null>(null)
  const picking = signal(false)
  const busy = signal(false)
  const small = ()=>ctx.width()<700
  const dirty = ()=>avatar()!==undefined || name()!==(current().name ?? owner) || bio()!==(current().bio ?? '')
  const nameError = ()=> !name().trim() ? '请输入昵称。' :
      /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(name()) ? '昵称不能包含换行或控制字符。':''
  const bioError = ()=> /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(bio())?'请移除简介中的特殊控制字符。':''
  cleanup(()=>{
    if (next) return
    if (ctx.state()?.user?.id===owner && dirty()) drafts.set(ctx,{id:owner,name:name(),bio:bio(),avatar:avatar()})
    else forgetProfile(ctx)
  })
  function reset() {
    name.set(current().name ?? owner)
    bio.set(current().bio ?? '')
    avatar.set(undefined)
    forgetProfile(ctx)
  }
  async function save() {
    if (busy() || !active() || nameError() || bioError()) return
    if (!dirty()) return next?.()
    busy.set(true)
    try {
      const {user} = await ctx.api('/home/profile',{name:name().trim(),bio:bio().trim(),avatar:avatar()})
      if (user?.id!==owner || ctx.state()?.user?.id!==owner) return
      forgetProfile(ctx)
      if (active()) {
        current.set(user)
        reset()
        ctx.toast('个人资料已保存')
      }
      await ctx.refresh()
      if (active()) next?.()
    } catch (e:any) { if (active()) ctx.toast(e.message) }
    finally { busy.set(false) }
  }
  async function changePhoto() {
    if (!active() || busy() || picking() || picked()) return
    picking.set(true)
    try {
      const [photo]=await Picker.pickImages({maxDimension:2048,quality:.94,format:'compatible'})
      if (!active() || !photo) return
      if (photo.file.size>20*1024*1024) return ctx.toast('图片数据过大，请换一张图片。')
      if (!['image/jpeg','image/png','image/webp'].includes(photo.file.type) ||
          !(photo.size.width>0 && photo.size.height>0 && Math.max(photo.size.width,photo.size.height)<=2048))
        return ctx.toast('请选择有效的 JPG、PNG 或 WebP 图片。')
      picked.set(photo)
    } catch { if(active()) ctx.toast('无法打开图片，请重新选择。') }
    finally { picking.set(false) }
  }
  const size = ()=>small()?78:104
  return <View style={card}>
    <View style={{height:next?108:small()?118:165,backgroundColor:'#dfd8ff',overflow:'hidden',alignItems:'flex-end',padding:14}}>
      <Image src={landscape} style={{position:'absolute',left:0,top:0,width:'100%',height:'100%',objectFit:'cover'}}/>
      <If when={!next}>
        <View role="link" accessibilityLabel="查看公开主页" onPress={()=>ctx.go(authorPath(owner))}
            style={{...row,backgroundColor:'#ffffffed',borderRadius:20,paddingHorizontal:14,height:35}}>
          <Text style={{...hint,color:'#332b56',fontWeight:560}}>查看公开主页</Text>
          <View style={{transform:[{rotate:'-45deg'}]}}><Icon name="arrow" color="#332b56" size={16}/></View>
        </View>
      </If>
    </View>
    <View style={{paddingHorizontal:small()?16:30,paddingBottom:23,gap:20}}>
      <View style={{...row,gap:small()?10:17,paddingTop:11}}>
        <View role="button" accessibilityLabel="选择头像图片" onPress={changePhoto}
            style={{marginTop:small()?-44:-60,width:size(),height:size(),padding:4,borderRadius:size()/2,backgroundColor:'#fff'}}>
          <If when={avatar()} else={<Avatar ctx={ctx} user={{id:owner,name:name().trim()||owner,avatar:avatar()===null?null:current().avatar}} size={size()-8}/>}>
            <Each of={[avatar()!]}>{data=><Photo data={data()} diameter={size()-8}/>}</Each>
          </If>
          <View style={{position:'absolute',right:0,bottom:0,borderWidth:3,borderColor:'#fff',backgroundColor:primary,
              width:33,height:33,borderRadius:17,alignItems:'center',justifyContent:'center'}}>
            <Icon name="camera" size={16} color="#fff"/>
          </View>
        </View>
        <View style={{flex:1,minWidth:0,gap:3}}>
          <Text style={{color:ink,fontWeight:660,fontSize:small()?18:22,numberOfLines:1}}>{name().trim()||owner}</Text>
          <Text style={{...hint,numberOfLines:1}}>{'@'+owner}</Text>
        </View>
        <View style={{...row,flexDirection:ctx.width()<500?'column':'row',gap:1}}>
          <Action text="更换头像" press={changePhoto} active disabled={busy()||picking()}/>
          <If when={avatar() || current().avatar && avatar()!==null}>
            <Action text="移除头像" press={()=>avatar.set(current().avatar?null:undefined)} disabled={busy()}/>
          </If>
        </View>
      </View>
      <Field label="昵称" limit={32} value={name} error={nameError()} disabled={busy()} placeholder="你希望大家怎么称呼你？"/>
      <Field label="个人简介" limit={160} value={bio} error={bioError()} disabled={busy()} multiline placeholder="介绍一下自己，或写下最近在关注的事…"/>
      <View style={{...edge,...wrap,justifyContent:'flex-end'}}>
        <Text style={{...hint,flexGrow:1,flexBasis:small()?'100%':200}}>头像、昵称和简介会显示在公开主页。</Text>
        <If when={dirty()}><Action text="撤销修改" press={reset} disabled={busy()}/></If>
        <Action solid text={busy()?'正在保存…':next?(dirty()?'保存并继续':'下一步'):'保存修改'}
          disabled={!next && !dirty() || !!nameError() || !!bioError() || busy() || picking()} press={save}/>
      </View>
    </View>
    <If when={picked()}>{photo=>
      <Crop photo={photo()} close={()=>picked.set(null)} accept={data=>{avatar.set(data);picked.set(null)}}/>
    }</If>
  </View>
}

export function Profile(props:{ctx:Context,next?:()=>void}) {
  const {ctx}=props
  const owner = ctx.state().user.id
  const profile = resource<Member>(async ({signal})=>{
    const response = await ctx.api('/home/profile',undefined,{signal})
    if (owner!==response.user?.id) throw new Error('账号已变化')
    return response.user
  })
  return <If when={profile()} else={
      <Empty message={profile.error()?'无法读取个人资料。':'正在读取个人资料…'}
        action={profile.error()?'重新加载':undefined} press={profile.refetch}/>
    }>
    {user=><ProfileFields ctx={ctx} member={user()} next={props.next}/>}
  </If>
}
