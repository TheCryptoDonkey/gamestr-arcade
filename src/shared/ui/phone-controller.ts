import {type ControllerHost} from '@forgesworn/joystick-host'
import {formatPairingCode,isControllerSpec,type ControllerSpec} from '@forgesworn/joystick-protocol'
import {PhoneInputState,neutralPhone,type PhoneSnapshot} from '../phone-input'
import './phone-controller.css'
import {menuPhoneSpec} from '../phone-specs'
import {DEFAULT_CONTROLLER_RELAY} from '../controller-relay'
export {menuPhoneSpec,gamePhoneSpec} from '../phone-specs'
export interface ArcadePhoneController {
  readonly paired: boolean
  readonly snapshot: PhoneSnapshot
  setSpec(spec: ControllerSpec): void
  disconnect(): void
  dispose(): void
}
/**
 * `relay` selects the controller relay at pairing time; it may change after the config loads.
 * `onPairingClosed` runs when a phone pairs and closes the dialog, after focus has returned to the button.
 */
export function mountPhoneController(onInput: (snapshot:PhoneSnapshot)=>void,relay:()=>string=()=>DEFAULT_CONTROLLER_RELAY,onPairingClosed?:()=>void): ArcadePhoneController {
  let host:ControllerHost|null = null, spec = menuPhoneSpec, paired = false, previous = '', snapshot = neutralPhone()
  const input = new PhoneInputState(spec)
  const opener = document.createElement('button'); opener.type='button'; opener.className='arcade-phone-open'; opener.textContent='Pair phone'; document.body.append(opener)
  const dialog = document.createElement('dialog'); dialog.className='arcade-phone-dialog'; dialog.setAttribute('aria-label','Pair your phone')
  const title = document.createElement('h2');title.textContent='Your phone is the controller'
  const intro = document.createElement('p');intro.textContent='Scan to play in your browser. No download needed.'
  const qrImage = document.createElement('img');qrImage.alt='QR code to open Joystick';qrImage.width=224;qrImage.height=224
  const code = document.createElement('strong');code.className='arcade-phone-code'
  const status = document.createElement('p');status.setAttribute('role','status')
  const apps = document.createElement('a');apps.textContent='Browser, iPhone, iPad and Android options';apps.target='_blank';apps.rel='noopener noreferrer'
  const close = document.createElement('button');close.type='button';close.textContent='Close';close.onclick=()=>dialog.close()
  const disconnect = document.createElement('button');disconnect.type='button';disconnect.textContent='Disconnect phone'
  dialog.append(title,intro,qrImage,code,status,apps,close,disconnect);document.body.append(dialog)
  let sentAt = 0
  const emit = (received=false)=> {
    const now=performance.now();snapshot=input.snapshot(now)
    const json=JSON.stringify(snapshot)
    // Repeat an unchanged held stick while the phone still sends it, so the receiver can tell it from a lost phone.
    if(json===previous && !(received && now-sentAt>=250))return
    previous=json;sentAt=now;onInput(snapshot)
  }
  const reset = (connected:boolean)=> {paired=connected;input.reset(connected);emit();opener.textContent=connected ? 'Phone connected' : 'Pair phone'}
  const leave = ()=> {host?.close();host=null;reset(false);status.textContent='Disconnected';code.textContent='';qrImage.removeAttribute('src')}
  disconnect.onclick=leave
  opener.onclick=async()=> {
    if(!host) {
      const {startControllerHost}=await import('@forgesworn/joystick-host')
      host=startControllerHost({ws:relay(),protocolVersion:2,pwaUrl:'https://pad.forgesworn.dev/'})
      host.setSpec(spec)
      input.setSpec(spec)
      code.textContent=formatPairingCode(host.sessionId)
      // Vendored SDK 0.4.3 omits its default relay from pairing links. The
      // current pad requires w= even for that relay, so name it on every link.
      const pairing=new URL(host.pairingUrl);pairing.searchParams.set('w',host.ws)
      const pairingUrl=pairing.href
      const url=new URL(pairingUrl);url.pathname='/get.html';apps.href=url.href
      status.textContent='Connecting to controller service…'
      host.onInput(frame=> {input.input(frame.k,frame.v,performance.now());emit(true)})
      host.onStatus(state=> {
        reset(state.kind==='paired');status.textContent=state.kind==='paired' ? 'Phone connected · ready to play' : state.kind==='waiting' ? 'Scan the QR or enter this code in Joystick' : state.kind==='reconnecting' ? 'Reconnecting · controls released' : state.kind==='closed' ? 'Controller service unavailable · retry pairing' : 'Connecting…'
        if(state.kind==='paired' && dialog.open) {dialog.close();onPairingClosed?.()}
      })
      host.onPlayerSuspend(()=>reset(false));host.onPlayerLeave(()=>reset(false))
      if(!dialog.open && !paired)dialog.showModal()
      const active=host
      const {encode,toSvg}=await import('@forgesworn/qr')
      if(host!==active)return
      qrImage.src=`data:image/svg+xml;charset=utf-8,${encodeURIComponent(toSvg(encode(pairingUrl,{ecc:'M',mode:'byte'}),{margin:1}))}`
    }
    if(!dialog.open && !paired)dialog.showModal()
  }
  const timer=window.setInterval(()=>emit(),50)
  window.addEventListener('pagehide',leave)
  return {get paired(){return paired},get snapshot(){return snapshot},setSpec(next){if(!isControllerSpec(next))return;spec=next;input.setSpec(next);host?.setSpec(next);emit()},disconnect:leave,dispose(){window.clearInterval(timer);window.removeEventListener('pagehide',leave);leave();opener.remove();dialog.remove()}}
}
