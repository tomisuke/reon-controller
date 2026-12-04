import {test,expect,beforeEach,afterEach,describe} from 'bun:test';
import {Window} from 'happy-dom';
import {readFileSync} from 'node:fs';
import {mockDevice} from './mock-device.js';
import {mockM5} from './mock-m5.js';
import {MOTION_SERVICE} from '../dist/motion.js';
import {manualFrame,stopFrame,THERMO,CHARACTERISTIC} from '../dist/protocol.js';
let w,hardware,m5Hardware,tasks,now,serial=0,fetchCount;
const originals={setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout,setInterval:globalThis.setInterval,clearInterval:globalThis.clearInterval,fetch:globalThis.fetch,now:Date.now};
const $=id=>w.document.getElementById(id);
const rssiOutputRows=()=>[...$('rssi-output-ranges').querySelectorAll('tr')].map(row=>[...row.cells].map(cell=>cell.textContent));
async function settle(){for(let i=0;i<150;i++)await Promise.resolve()}
async function click(id){$(id).click();await settle()}
async function output(kind,level){w.document.querySelector('[data-output="'+kind+'"][data-level="'+level+'"]').click();await settle()}
async function change(id,value){const n=$(id);if(n.type==='checkbox')n.checked=value;else n.value=String(value);n.dispatchEvent(new w.Event('change'));await settle()}
async function distance(score,extra={}){window.dispatchEvent(new w.CustomEvent('reon-distance',{detail:{score,personCount:2,fresh:true,timestamp:new Date(Date.now()).toISOString(),...extra}}));await settle()}
// Records 80cm at score `near` and 160cm at score `far` (fullScale 1): 3 fresh 2-person frames over the 3 s window.
async function calibrate(near=20,far=60){for(const [id,score] of [['distance-calib-near',near],['distance-calib-far',far]]){await distance(score);await click(id);for(let i=0;i<3;i++){await distance(score);await advance(1000)}}}
async function rssi(rssiDbm,status='ready'){
 window.dispatchEvent(new w.CustomEvent('reon-rssi',{detail:{status,rssiDbm,receivedAt:Date.now()}}));await settle();
}
async function repeatRssi(value,count=8){
 for(let i=0;i<count;i++){await advance(500);await rssi(value);}
}
async function recordRssiCalibration(point,values){
 await rssi(values[0]);await click('rssi-calib-'+point);
 for(const value of values){await advance(500);await rssi(value);}
 await advance(3000-values.length*500);
}
async function advance(ms){now+=ms;for(const[id,t]of [...tasks]){if(t.time<=now){if(t.repeat)t.time=now+t.repeat;else tasks.delete(id);await t.fn();await settle()}}}
beforeEach(async()=>{
 w=new Window({url:'http://localhost:4173',settings:{disableCSSFileLoading:true,disableJavaScriptFileLoading:true,disableJavaScriptEvaluation:true}});
 w.document.body.innerHTML=readFileSync(new URL('../dist/index.html',import.meta.url),'utf8').split('<body>')[1].split('</body>')[0].replace(/<script[\s\S]*?<\/script>/g,'');
 globalThis.window=w;globalThis.document=w.document;globalThis.localStorage=w.localStorage;globalThis.CustomEvent=w.CustomEvent;
 hardware=mockDevice(w);m5Hardware=mockM5(w);Object.defineProperty(globalThis,'navigator',{configurable:true,value:{bluetooth:{requestDevice:async options=>options.filters.some(f=>f.services?.includes(MOTION_SERVICE))?m5Hardware.device:hardware.device}}});
 tasks=new Map();now=Date.parse('2026-10-20T00:00:00Z');Date.now=()=>now;let timer=0;
 globalThis.setTimeout=(fn,ms=0)=>{tasks.set(++timer,{fn,time:now+ms});return timer};globalThis.setInterval=(fn,ms)=>{tasks.set(++timer,{fn,time:now+ms,repeat:ms});return timer};globalThis.clearTimeout=globalThis.clearInterval=id=>tasks.delete(id);
 fetchCount=0;globalThis.fetch=async()=>({ok:true,json:async()=>({temperature:++fetchCount%2?29.01:29,humidity:60})});
 await import(`../dist/app.js?ui-test=${++serial}`);await settle();await advance(900);
});
afterEach(async()=>{globalThis.setTimeout=originals.setTimeout;globalThis.clearTimeout=originals.clearTimeout;globalThis.setInterval=originals.setInterval;globalThis.clearInterval=originals.clearInterval;globalThis.fetch=originals.fetch;Date.now=originals.now;await w.happyDOM.abort()});
describe('controller integration',()=>{
 test('StickS3 records independent warm and cool positions and sends the mapped output with camera off',async()=>{
  await calibrate();
  await click('connect');
  expect($('distance-enabled').checked).toBe(false);
  expect($('rssi-calib-near-label').textContent).toBe('温熱2の位置');
  expect($('rssi-calib-far-label').textContent).toBe('冷却3の位置');
  expect($('rssi-calib-state').textContent).toBe('未設定');
  expect($('rssi-output-settings').hidden).toBe(true);
  await rssi(-60);await change('rssi-auto',true);
  expect($('rssi-auto').checked).toBe(false);
  await recordRssiCalibration('near',[-61,-45,-60,-60,-62]);
  expect($('rssi-calib-state').textContent).toBe('冷却3が未記録');
  expect($('rssi-output-settings').hidden).toBe(true);
  await recordRssiCalibration('far',[-80,-81,-80,-100,-79]);
  expect($('rssi-calib-state').textContent).toBe('完了');
  expect($('rssi-output-settings').hidden).toBe(false);
  expect(rssiOutputRows()).toEqual([
   ['-85 未満','冷却 5'],['-85 以上、-75 未満','冷却 3'],['-75 以上、-65 以下','停止'],
   ['-65 超、-55 以下','温熱 2'],['-55 超','温熱 4'],
  ]);
  expect(JSON.parse(localStorage.getItem('reon-rssi-calibration-v1'))).toEqual({near:-60,far:-80});
  await repeatRssi(-60);await change('rssi-auto',true);
  expect($('output-status').textContent).toBe('温熱 2');
  await distance(100,{status:'stopped',fresh:false});
  expect($('output-status').textContent).toBe('温熱 2');
  await repeatRssi(-68);expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(true);
  await repeatRssi(-80);expect($('output-status').textContent).toBe('冷却 3');
  await change('distance-auto',true);
  expect($('distance-auto').checked).toBe(false);
  expect($('rssi-auto').checked).toBe(true);
  await distance(28);await change('distance-auto',true);
  expect($('output-status').textContent).toBe('温熱 1');
  expect($('distance-auto').checked).toBe(true);
  expect($('rssi-auto').checked).toBe(false);
  await rssi(null,'missing');
  expect($('output-status').textContent).toBe('温熱 1');
  expect($('distance-calib-state').textContent).toBe('完了');
  expect($('rssi-calib-state').textContent).toBe('完了');
  await repeatRssi(-80,3);await change('rssi-auto',true);
  expect($('output-status').textContent).toBe('冷却 3');
  expect($('distance-auto').checked).toBe(false);
  expect($('rssi-auto').checked).toBe(true);
  await click('rssi-calib-reset');
  expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(false);
  expect($('rssi-output-settings').hidden).toBe(true);
  expect(JSON.parse(localStorage.getItem('reon-distance-calibration-v2')).near).toBe(.2);
 });
 test('StickS3 saves and restores editable thresholds and applies them to the current output',async()=>{
  await recordRssiCalibration('near',[-60,-60,-60]);
  await recordRssiCalibration('far',[-80,-80,-80]);
  await click('connect');
  await repeatRssi(-62);await change('rssi-auto',true);
  const fields=[...$('rssi-threshold-fields').querySelectorAll('input')];
  $('rssi-threshold-editor').open=true;
  expect(fields.map(input=>input.valueAsNumber)).toEqual([-55,-65,-75,-85]);
  fields[1].value='-60.25';fields[2].value='-72';
  await repeatRssi(-62);
  expect(fields[1].value).toBe('-60.25');
  expect($('output-status').textContent).toBe('温熱 2');
  await click('rssi-threshold-save');
  expect(rssiOutputRows()[2][0]).toBe('-72 以上、-60.25 以下');
  expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(true);
  const storageKey='reon-rssi-calibration-v1';
  const saved={near:-60,far:-80,thresholds:[-55,-60.25,-72,-85]};
  expect(JSON.parse(localStorage.getItem(storageKey))).toEqual(saved);
  fields[1].value='-55';
  await click('rssi-threshold-save');
  expect($('rssi-threshold-message').textContent).toContain('小さく');
  fields[1].value='';
  await click('rssi-threshold-save');
  expect($('rssi-threshold-message').textContent).toContain('-127〜20');
  expect(JSON.parse(localStorage.getItem(storageKey))).toEqual(saved);
  expect($('output-status').textContent).toBe('停止');
  await click('rssi-threshold-reset');
  expect($('output-status').textContent).toBe('温熱 2');
  expect(fields.map(input=>input.valueAsNumber)).toEqual([-55,-65,-75,-85]);
  expect(JSON.parse(localStorage.getItem(storageKey))).toEqual({near:-60,far:-80});
 });
 test('StickS3 preserves the held output when thresholds change during a signal gap',async()=>{
  await recordRssiCalibration('near',[-60,-60,-60]);
  await recordRssiCalibration('far',[-80,-80,-80]);
  await click('connect');
  await repeatRssi(-62);await change('rssi-auto',true);
  await rssi(null,'missing');
  $('rssi-threshold-editor').open=true;
  $('rssi-threshold-fields').querySelectorAll('input')[1].value='-60';
  await click('rssi-threshold-save');
  expect($('output-status').textContent).toBe('温熱 2');
  await repeatRssi(-62,2);
  expect($('output-status').textContent).toBe('温熱 2');
  await repeatRssi(-62,1);
  expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(true);
  await recordRssiCalibration('near',[-64,-64,-64]);
  expect(JSON.parse(localStorage.getItem('reon-rssi-calibration-v1'))).toEqual({near:-64,far:-80});
  expect(rssiOutputRows()[2][0]).toBe('-76 以上、-68 以下');
  expect($('rssi-calib-message').textContent).toContain('自動計算');
 });
 test('RSSI rejects a single spike and weights sustained changes by notification timing',async()=>{
  await click('connect');
  await recordRssiCalibration('near',[-60,-60,-60,-60,-60]);
  await recordRssiCalibration('far',[-80,-80,-80,-80,-80]);
  await rssi(null,'missing');
  await repeatRssi(-60,2);
  await change('rssi-auto',true);
  expect($('rssi-auto').checked).toBe(false);
  expect($('rssi-smoothed-value').textContent).toBe('—');
  await repeatRssi(-60,1);
  await change('rssi-auto',true);
  expect($('output-status').textContent).toBe('温熱 2');
  const writes=hardware.writes.length;
  await repeatRssi(-80,1);
  await repeatRssi(-60,2);
  expect($('rssi-smoothed-value').textContent).toBe('-60.0 dBm');
  expect(hardware.writes.length).toBe(writes);
  await repeatRssi(-80,1);
  expect($('rssi-smoothed-value').textContent).toBe('-60.0 dBm');
  await repeatRssi(-80,1);
  expect($('rssi-smoothed-value').textContent).toBe('-65.7 dBm');
  expect($('output-status').textContent).toBe('停止');
  await advance(250);await rssi(-80);
  expect($('rssi-smoothed-value').textContent).toBe('-67.9 dBm');
  expect($('output-status').textContent).toBe('停止');
  await repeatRssi(-80,2);
  expect($('output-status').textContent).toBe('停止');
  await repeatRssi(-80,1);
  expect($('output-status').textContent).toBe('冷却 3');
 });
 test('RSSI gaps hold the last output, stop at 15 seconds, and never resume after the deadline',async()=>{
  await click('connect');
  await recordRssiCalibration('near',[-60,-60,-60,-60,-60]);
  await recordRssiCalibration('far',[-80,-80,-80,-80,-80]);
  for(const status of ['missing','reconnecting','stale']){
   await repeatRssi(-60);await change('rssi-auto',true);
   expect($('output-status').textContent).toBe('温熱 2');
   if(status==='stale')await advance(2000);
   else await rssi(null,status);
   const count=hardware.writes.length;
   await advance(2500);
   expect($('rssi-link-status').textContent).toContain('出力保持中');
   expect($('output-status').textContent).toBe('温熱 2');
   expect($('rssi-auto').checked).toBe(true);
   expect(hardware.writes.length).toBe(count);
   await repeatRssi(-80,2);
   expect($('rssi-smoothed-value').textContent).toBe('—');
   expect($('output-status').textContent).toBe('温熱 2');
   expect(hardware.writes.length).toBe(count);
   await repeatRssi(-80,1);
   expect($('output-status').textContent).toBe('冷却 3');
   expect($('rssi-link-status').textContent).toBe('連動中');
  }
  await repeatRssi(-60);
  await advance(7000);await rssi(null,'missing');
  await advance(7999);await rssi(null,'missing');
  expect($('output-status').textContent).toBe('温熱 2');
  await advance(1);
  expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(false);
  await rssi(-80);expect($('output-status').textContent).toBe('停止');
  await repeatRssi(-60,4);await change('rssi-auto',true);
  expect($('rssi-auto').checked).toBe(true);
  now+=15000;
  await rssi(-80);
  expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(false);
  await repeatRssi(-60,4);await change('rssi-auto',true);
  expect($('rssi-auto').checked).toBe(true);
  await rssi(null,'disconnected');
  expect($('output-status').textContent).toBe('停止');
  expect($('rssi-auto').checked).toBe(false);
  await rssi(-60);await rssi(null,'missing');await change('rssi-auto',true);
  expect($('rssi-auto').checked).toBe(false);
 });
 test('RSSI reaches both outer levels after recording just the two inner positions',async()=>{
  expect($('rssi-calibration').querySelectorAll('.calib-row')).toHaveLength(2);
  await recordRssiCalibration('near',[-60,-60,-60]);
  await recordRssiCalibration('far',[-80,-80,-80]);
  await click('connect');
  await repeatRssi(-90);await change('rssi-auto',true);
  const seen=[$('output-status').textContent];
  for(const value of [-82,-70,-58,-50]){
   await repeatRssi(value,18);
   seen.push($('output-status').textContent);
   expect($('rssi-auto').checked).toBe(true);
  }
  expect(seen).toEqual(['冷却 5','冷却 3','停止','温熱 2','温熱 4']);
  expect(hardware.writes.filter(write=>write.name==='mode').map(write=>write.frame)).toEqual([
   [...manualFrame(THERMO.cool,5)],
   [...manualFrame(THERMO.cool,3)],
   [...stopFrame(THERMO.cool)],
   [...manualFrame(THERMO.warm,2)],
   [...manualFrame(THERMO.warm,4)],
  ]);
 });
 test('interrupted or indistinguishable RSSI recordings preserve the saved calibration',async()=>{
  await click('rssi-calib-near');
  expect($('rssi-calib-message').textContent).toContain('StickS3-B');
  await recordRssiCalibration('near',[-60,-60,-60,-60,-60]);
  await recordRssiCalibration('far',[-80,-80,-80,-80,-80]);
  await recordRssiCalibration('far',[-61,-61,-61,-61,-61]);
  expect($('rssi-calib-message').textContent).toContain('3 dBm');
  await click('rssi-calib-near');
  await rssi(null,'missing');
  expect($('rssi-calib-message').textContent).toContain('記録を中止');
  await rssi(-70);await click('rssi-calib-near');
  await advance(1500);
  for(let i=0;i<4;i++)await rssi(-70);
  await advance(1500);
  expect($('rssi-calib-message').textContent).toContain('記録できませんでした');
  expect(JSON.parse(localStorage.getItem('reon-rssi-calibration-v1'))).toEqual({near:-60,far:-80});
 });
 test('distance needs a connected REON, completed calibration and a fresh measurement before arming',async()=>{await distance(20);await change('distance-auto',true);expect($('distance-auto').checked).toBe(false);await click('connect');await distance(20);await change('distance-auto',true);expect($('distance-auto').checked).toBe(false);expect($('toast').textContent).toContain('キャリブレーション');await calibrate();await distance(100,{fresh:false});await change('distance-auto',true);expect($('distance-auto').checked).toBe(false);await distance(20);await change('distance-auto',true);expect($('distance-auto').checked).toBe(true)});
 test('calibrated distance maps 80cm to warm2, 112cm to stop and 160cm to cool3 linearly',async()=>{await click('connect');await calibrate();expect($('distance-calib-state').textContent).toBe('完了');await distance(20);await change('distance-auto',true);const seen=[];for(const s of [20,28,36,44,52,60,90,5]){await distance(s);seen.push($('output-status').textContent)}expect(seen).toEqual(['温熱 2','温熱 1','停止','冷却 1','冷却 2','冷却 3','冷却 3','温熱 2']);expect($('distance-auto').checked).toBe(true);await distance(36);expect($('distance-estimate').textContent).toBe('約 112 cm')});
 test('calibration is stored as a diagonal ratio, so changing the 100-distance setting keeps the mapping',async()=>{await click('connect');await calibrate();const saved=JSON.parse(localStorage.getItem('reon-distance-calibration-v2'));expect(saved.near).toBeCloseTo(.2);expect(saved.far).toBeCloseTo(.6);await distance(40,{fullScale:.5});await change('distance-auto',true);expect($('output-status').textContent).toBe('温熱 2');await distance(100,{fullScale:.6,personCount:2});expect($('output-status').textContent).toBe('冷却 3')});
 test('calibration requires exactly two continuously detected people',async()=>{await click('connect');await distance(20,{personCount:3});await click('distance-calib-near');expect($('distance-calib-message').textContent).toContain('2人だけ');expect($('distance-calib-near-value').textContent).toBe('未記録');await distance(20);await click('distance-calib-near');expect($('distance-calib-state').textContent).toBe('計測中');for(let i=0;i<3;i++){await distance(20,{personCount:1});await advance(1000)}expect($('distance-calib-message').textContent).toContain('記録できませんでした');expect($('distance-calib-state').textContent).toBe('未設定');await distance(20);await click('distance-calib-near');await distance(20);await distance(20,{personCount:1});await distance(20,{personCount:1});await distance(20,{personCount:1});await advance(3000);expect($('distance-calib-message').textContent).toContain('記録できませんでした');await distance(20);await click('distance-calib-near');await distance(20);await advance(1500);await distance(20);await advance(1500);expect($('distance-calib-near-value').textContent).toContain('記録済み')});
 test('a contradictory recording clears the other point and disarms the link',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);await distance(70);await click('distance-calib-near');for(let i=0;i<3;i++){await distance(70);await advance(1000)}expect($('distance-calib-state').textContent).toBe('160cmが未記録');expect($('distance-calib-message').textContent).toContain('160cmの記録を消去');expect($('distance-auto').checked).toBe(false);expect($('output-status').textContent).toBe('停止')});
 test('calibration reset stops and disarms distance control',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);await click('distance-calib-reset');expect($('distance-auto').checked).toBe(false);expect($('output-status').textContent).toBe('停止');expect(JSON.parse(localStorage.getItem('reon-distance-calibration-v2')).near).toBe(null);expect($('distance-estimate').textContent).toBe('未キャリブレーション')});
 test('fresh zero or one person counts as beyond 160cm and holding keeps previous output',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);await distance(20,{personCount:1,holding:true,holdRemainingMs:1000});expect($('output-status').textContent).toBe('温熱 2');await advance(1000);expect($('output-status').textContent).toBe('冷却 3');await distance(100,{personCount:0});expect($('distance-auto').checked).toBe(true);expect($('distance-estimate').textContent).toContain('2人未満')});
 test('locked pair loss stops and disarms REON while bystanders remain visible',async()=>{
   await click('connect');await calibrate();
   const locked={targetState:'locked',personCount:3,distanceRatio:.2};
   await distance(100,locked);await change('distance-auto',true);
   expect($('output-status').textContent).toBe('温熱 2');
   await distance(100,{...locked,holding:true,holdRemainingMs:1000});
   expect($('output-status').textContent).toBe('温熱 2');
   await advance(1000);
   expect($('output-status').textContent).toBe('停止');
   expect($('distance-auto').checked).toBe(false);
   await distance(20,locked);
   expect($('output-status').textContent).toBe('停止');
 });
 test('identical distance output does not resend BLE commands',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);const count=hardware.writes.length;for(let i=0;i<10;i++)await distance(14+i);await advance(1000);expect(hardware.writes.length).toBe(count)});
 test('distance update expiry stops, disarms and needs explicit restart',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);await advance(5001);expect($('distance-auto').checked).toBe(false);expect($('output-status').textContent).toBe('停止');const count=hardware.writes.length;await distance(100);expect(hardware.writes.length).toBe(count)});
 test('measurement OFF or error stops distance-driven operation immediately',async()=>{await click('connect');await calibrate();await distance(100);await change('distance-auto',true);await distance(100,{fresh:false,status:'stopped'});expect($('distance-auto').checked).toBe(false);expect($('output-status').textContent).toBe('停止')});
 test('turning distance link OFF stops output',async()=>{await click('connect');await calibrate();await distance(100);await change('distance-auto',true);await change('distance-auto',false);expect($('output-status').textContent).toBe('停止')});
 test('manual level and manual stop cancel distance control',async()=>{await click('connect');await calibrate();await distance(60);await change('distance-auto',true);await output('warm',2);expect($('distance-auto').checked).toBe(false);await distance(60);expect($('output-status').textContent).toBe('温熱 2');await change('distance-auto',true);await click('power');expect($('distance-auto').checked).toBe(false);expect($('output-status').textContent).toBe('停止')});
 test('device-originated stop disarms distance without restarting or writing',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);hardware.notify('mode',stopFrame(THERMO.cool));await settle();expect($('distance-auto').checked).toBe(false);const count=hardware.writes.length;await distance(100);await advance(1000);expect(hardware.writes.length).toBe(count);expect($('output-status').textContent).toBe('停止')});
 test('distance disconnection cancels automation',async()=>{await click('connect');await calibrate();await distance(20);await change('distance-auto',true);hardware.device.gatt.disconnect();await settle();expect($('distance-auto').checked).toBe(false)});
 test('distance and other automations are mutually exclusive',async()=>{await click('demo');await calibrate();await change('sensor-auto',true);await distance(20);await change('distance-auto',true);expect($('sensor-auto').checked).toBe(false);await change('motion-auto',true);expect($('distance-auto').checked).toBe(false);await change('distance-auto',true);expect($('motion-auto').checked).toBe(false);await change('sensor-auto',true);expect($('distance-auto').checked).toBe(false)});
 test('manual override cancels a distance job still preparing manual settings',async()=>{await click('connect');await calibrate();await distance(60);$('distance-auto').checked=true;$('distance-auto').dispatchEvent(new w.Event('change'));await output('warm',2);expect($('distance-auto').checked).toBe(false);expect($('output-status').textContent).toBe('温熱 2');expect(hardware.writes.filter(x=>x.name==='mode').map(x=>x.frame[3])).toEqual([2])});
 test('a delayed in-flight change still restores the latest distance output',async()=>{
  const original=hardware.device.gatt.getPrimaryService;let release,delayed=false;
  hardware.device.gatt.getPrimaryService=async function(id){const service=await original.call(this,id),get=service.getCharacteristic;service.getCharacteristic=async function(uuid){const characteristic=await get.call(this,uuid);if(uuid===CHARACTERISTIC.mode){const write=characteristic.writeValueWithResponse;characteristic.writeValueWithResponse=async function(frame){if(delayed){delayed=false;await new Promise(resolve=>release=resolve);}return write.call(this,frame)};}return characteristic};return service};
  await click('connect');await calibrate();await distance(60);await change('distance-auto',true);delayed=true;await distance(20);expect(release).toBeFunction();await distance(60);release();await settle();expect($('output-status').textContent).toBe('冷却 3');expect(hardware.writes.filter(x=>x.name==='mode').slice(-2).map(x=>x.frame[3])).toEqual([2,1]);
 });
 test('current output changes after device confirmation instead of the initial click',async()=>{await output('cool',3);w.document.querySelector('[data-output="warm"][data-level="2"]').click();expect($('output-status').textContent).toBe('冷却 3');await settle();expect($('output-status').textContent).toBe('温熱 2')});
 test('removed secondary features are absent and cold/warm banks are available immediately',()=>{for(const id of ['timer','wave','auto-start','quick-launch','history-dialog','skeleton','dial-ticks'])expect($(id)).toBe(null);expect(w.document.querySelector('[data-preset]')).toBe(null);expect($('cool-levels').children.length).toBe(5);expect($('warm-levels').children.length).toBe(3)});
 test('a warm level can connect and start in one click and obey reported capability',async()=>{hardware=mockDevice(w,{levels:4});await output('warm',2);expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame.slice(3,6)).toEqual([2,1,0]);expect($('warm-levels').children.length).toBe(3);expect($('output-status').textContent).toBe('温熱 2')});

 test('compact screen renders without an overlay and disconnected telemetry is empty',()=>{expect($('skeleton')).toBe(null);expect($('ambient-temp').textContent).toBe('—');expect($('battery').textContent).toBe('—');expect($('wave')).toBe(null)});
 test('M5 acceleration is visible independently of REON connection',async()=>{await click('m5-connect');expect($('m5-status').textContent).toBe('加速度を受信中');expect($('motion-value').textContent).toBe('0.000');expect(hardware.writes).toHaveLength(0);await change('motion-auto',true);expect($('motion-auto').checked).toBe(false)});
 test('M5 chooser can be cancelled without full-screen loading',async()=>{navigator.bluetooth.requestDevice=()=>new Promise(()=>{});await click('m5-connect');expect($('m5-connect-label').textContent).toBe('キャンセル');expect($('skeleton')).toBe(null);await click('m5-connect');expect($('m5-connect-label').textContent).toBe('接続')});
 test('M5 chooser timeout releases pending state',async()=>{navigator.bluetooth.requestDevice=()=>new Promise(()=>{});await click('m5-connect');await advance(45001);expect($('motion-error').textContent).toContain('時間切れ');expect($('m5-connect-label').textContent).toBe('接続')});
 test('real BLE motion samples immediately change cool to warm and back',async()=>{await click('connect');await click('m5-connect');await change('motion-auto',true);m5Hardware.emit({z:2});await settle();expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame.slice(3,5)).toEqual([2,1]);m5Hardware.emit({z:1});await settle();expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame.slice(3,5)).toEqual([1,2]);expect($('motion-auto').checked).toBe(true)});
 test('motion midpoint stops without disabling future motion response',async()=>{await click('connect');await click('m5-connect');await change('motion-auto',true);m5Hardware.emit({z:1.5});await settle();expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[3]).toBe(3);expect($('motion-auto').checked).toBe(true);m5Hardware.emit({z:2});await settle();expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[3]).toBe(2)});
 test('stale acceleration stops and does not restart on a later sample',async()=>{await click('connect');await click('m5-connect');await change('motion-auto',true);await advance(1501);expect($('motion-auto').checked).toBe(false);expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[3]).toBe(3);const count=hardware.writes.length;m5Hardware.emit({z:2});await settle();expect(hardware.writes.length).toBe(count)});
 test('M5 disconnection stops output and clears acceleration',async()=>{await click('connect');await click('m5-connect');await change('motion-auto',true);m5Hardware.device.gatt.disconnect();await settle();expect($('motion-auto').checked).toBe(false);expect($('motion-value').textContent).toBe('—');expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[3]).toBe(3)});
 test('manual selection disables motion control',async()=>{await click('connect');await click('m5-connect');await change('motion-auto',true);await output('cool',4);expect($('motion-auto').checked).toBe(false);const count=hardware.writes.length;m5Hardware.emit({z:2});await settle();expect(hardware.writes.length).toBe(count)});
 test('ambient and acceleration control are mutually exclusive',async()=>{await click('demo');await change('sensor-auto',true);await change('motion-auto',true);expect($('sensor-auto').checked).toBe(false);await change('sensor-auto',true);expect($('motion-auto').checked).toBe(false)});
 test('demo motion slider runs without hardware writes',async()=>{await click('demo');await change('motion-auto',true);expect($('motion-output').textContent).toBe('冷却 3');$('motion-demo-input').value='1';$('motion-demo-input').dispatchEvent(new w.Event('input'));await settle();expect($('motion-output').textContent).toBe('温熱 2');expect($('output-status').textContent).toBe('温熱 2');expect(hardware.writes).toHaveLength(0)});
 test('motion sensitivity saves and invalid input is restored',async()=>{await change('motion-scale-input',2);expect(JSON.parse(localStorage.getItem('reon-motion-config')).fullScale).toBe(2);await change('motion-scale-input',0);expect($('motion-scale-input').value).toBe('2')});
 test('REON disconnect also disables motion control',async()=>{await click('connect');await click('m5-connect');await change('motion-auto',true);hardware.device.gatt.disconnect();await settle();expect($('motion-auto').checked).toBe(false)});
 test('pending chooser never covers the page and offers cancellation',async()=>{navigator.bluetooth.requestDevice=()=>new Promise(()=>{});await click('connect');expect($('skeleton')).toBe(null);expect($('connection-feedback').hidden).toBe(false);expect($('connection-message').textContent).toBe('ブラウザのデバイス選択待ち');expect($('connect').disabled).toBe(false);expect($('connect-label').textContent).toBe('キャンセル');expect($('power').disabled).toBe(true);await click('connect');expect($('connection-feedback').hidden).toBe(true);expect($('power').disabled).toBe(false)});
 test('requestDevice is called synchronously within the click',async()=>{let called=false;navigator.bluetooth.requestDevice=()=>{called=true;return new Promise(()=>{})};$('connect').click();expect(called).toBe(true);await click('connect')});
 test('chooser timeout ends connecting and gives persistent browser guidance',async()=>{navigator.bluetooth.requestDevice=()=>new Promise(()=>{});await click('connect');await advance(45001);expect($('connect-label').textContent).toBe('デバイスを接続');expect($('connection-message').textContent).toContain('デバイス選択の応答がありません');expect($('connection-spinner').hidden).toBe(true);expect($('skeleton')).toBe(null)});
 test('late chooser result cannot connect after cancellation',async()=>{let resolve;navigator.bluetooth.requestDevice=()=>new Promise(r=>resolve=r);await click('connect');await click('connect');resolve(hardware.device);await settle();expect(hardware.writes).toHaveLength(0);expect($('connection-state').textContent).toBe('未接続')});
 test('a pending native chooser blocks overlapping selection and releases after it closes',async()=>{let resolve;navigator.bluetooth.requestDevice=()=>new Promise(r=>resolve=r);await click('connect');await click('connect');navigator.bluetooth.requestDevice=async()=>hardware.device;await click('connect');expect($('connection-message').textContent).toContain('先に開いた');resolve(hardware.device);await settle();expect($('connection-state').textContent).toBe('未接続');await click('connect');expect($('connection-state').textContent).toBe('接続済み')});
 test('hung GATT connection times out and becomes retryable',async()=>{hardware.device.gatt.connect=()=>new Promise(()=>{});await click('connect');expect($('connection-message').textContent).toBe('本体に接続中…');await advance(20001);expect($('connection-message').textContent).toContain('時間切れ');expect($('connect-label').textContent).toBe('デバイスを接続');expect($('power').disabled).toBe(false)});
 test('transient GATT failure retries the selected REON without reopening the chooser',async()=>{
  let picks=0, attempts=0;const connect=hardware.device.gatt.connect.bind(hardware.device.gatt);
  navigator.bluetooth.requestDevice=async()=>{picks++;return hardware.device;};
  hardware.device.gatt.connect=()=>{if(++attempts===1)throw new DOMException('temporarily unavailable','NetworkError');return connect();};
  await click('connect');expect($('connection-message').textContent).toContain('再試行');
  await advance(350);expect($('connection-state').textContent).toBe('接続済み');
  expect(picks).toBe(1);expect(attempts).toBe(2);
 });
 test('cancelled automatic REON recovery does not call native GATT again',async()=>{
  await click('connect');hardware.device.gatt.disconnect();await settle();
  expect($('connection-state').textContent).toBe('再接続中');
  await click('connect');await advance(10000);
  expect($('connection-state').textContent).toBe('未接続');
  expect(hardware.writes.filter(write=>write.name==='owner')).toHaveLength(1);
 });
 test('M5 reconnects to the selected sensor and keeps motion output disarmed',async()=>{
  await click('connect');await click('m5-connect');await change('motion-auto',true);
  navigator.bluetooth.requestDevice=()=>{throw Error('must reuse the device');};
  m5Hardware.device.gatt.disconnect();await settle();
  expect($('m5-status').textContent).toContain('再接続中');
  await advance(350);expect($('m5-status').textContent).toBe('加速度を受信中');
  expect(m5Hardware.calls).toEqual(['subscribe','subscribe']);
  expect($('motion-auto').checked).toBe(false);
  const writes=hardware.writes.length;m5Hardware.emit({z:2});await settle();expect(hardware.writes).toHaveLength(writes);
 });
 test('security failure remains visible with direct-browser instructions',async()=>{navigator.bluetooth.requestDevice=()=>Promise.reject(new DOMException('blocked','SecurityError'));await click('connect');expect($('connection-message').textContent).toContain('Bluetoothの利用が許可されていません');expect($('connection-message').textContent).toContain('Chrome / Edge');expect($('skeleton')).toBe(null)});
 test('browser without requestDevice fails immediately without loading',async()=>{navigator.bluetooth={};await click('connect');expect($('connection-message').textContent).toContain('対応していません');expect($('connect-label').textContent).toBe('デバイスを接続');expect($('skeleton')).toBe(null)});
 test('connection failure can be retried and clears the persistent message',async()=>{navigator.bluetooth.requestDevice=()=>Promise.reject(new DOMException('cancelled','NotFoundError'));await click('connect');expect($('connection-message').textContent).toContain('選択されませんでした');navigator.bluetooth.requestDevice=async()=>hardware.device;await click('connect');expect($('connection-feedback').hidden).toBe(true);expect($('connection-state').textContent).toBe('接続済み')});
 test('GATT NotSupported displays exact failing operation and original error details',async()=>{hardware=mockDevice(w,{errors:{'owner.writeValueWithResponse':{message:'GATT operation failed for unknown reason.'}}});await click('connect');expect($('connection-message').textContent).toContain('owner.write');expect($('connection-message').textContent).not.toContain('対応ブラウザで開いて');expect($('connection-details').hidden).toBe(false);expect($('connection-diagnostic').textContent).toContain('GATT operation failed for unknown reason.');expect($('settings-connection-diagnostic').textContent).toContain('NotSupportedError')});
 test('notification fallback keeps controller connected and exposes compatibility details',async()=>{hardware=mockDevice(w,{errors:{'mode.startNotifications':{message:'Not supported'}}});await click('connect');expect($('connection-state').textContent).toBe('接続済み');expect($('settings-connection-diagnostic').textContent).toContain('mode.startNotifications');expect($('connection-feedback').hidden).toBe(true);hardware.device.gatt.disconnect();await settle()});
 test('connect-and-start is one action and writes the selected level',async()=>{await click('power');expect($('connection-state').textContent).toBe('接続済み');expect($('power-label').textContent).toBe('運転を停止');expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[4]).toBe(2)});
 test('cold and warm levels are visible together and send directly without wave',async()=>{await output('cool',4);expect($('output-status').textContent).toBe('冷却 4');await output('warm',2);expect($('output-status').textContent).toBe('温熱 2');expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame.slice(3,6)).toEqual([2,1,0]);await output('cool',1);expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame.slice(3,5)).toEqual([1,0]);expect($('cool-levels').children.length).toBe(5);expect($('warm-levels').children.length).toBe(4)});
 test('stop writes a real stop frame',async()=>{await click('power');await click('power');expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[3]).toBe(3);expect($('power-label').textContent).toBe('運転を開始')});
 test('demo cannot transmit hardware commands',async()=>{await click('demo');await click('power');await output('cool',4);expect($('connection-state').textContent).toBe('デモモード');expect(hardware.writes).toHaveLength(0);expect($('power-label').textContent).toBe('運転を停止');await click('demo');expect($('ambient-temp').textContent).toBe('—')});
 test('sensor automation refuses absent readings',async()=>{await click('power');await change('sensor-auto',true);expect($('sensor-auto').checked).toBe(false);expect($('sensor-dialog').open).toBe(true)});
 test('JSON API alternating boundary values issue every command without delay',async()=>{await click('power');w.document.querySelector('[data-source="api"]').click();$('sensor-url').value='https://example.com/sensor';$('api-panel').dispatchEvent(new w.Event('submit',{cancelable:true}));await settle();await change('sensor-auto',true);await advance(1000);await advance(1000);await advance(1000);expect(hardware.writes.filter(w=>w.name==='mode').slice(-4).map(w=>w.frame[4]+1)).toEqual([5,3,5,3]);expect($('sensor-auto').checked).toBe(true)});
 test('manual input overrides sensor automation',async()=>{await click('demo');await change('sensor-auto',true);expect($('sensor-auto').checked).toBe(true);await output('cool',4);expect($('sensor-auto').checked).toBe(false)});
 test('stale sensors stop device after 30 seconds',async()=>{await click('power');$('sensor-url').value='https://example.com/sensor';$('api-panel').dispatchEvent(new w.Event('submit',{cancelable:true}));await settle();await change('sensor-auto',true);globalThis.fetch=async()=>{throw Error('offline')};await advance(31001);expect($('sensor-auto').checked).toBe(false);expect(hardware.writes.filter(w=>w.name==='mode').at(-1).frame[3]).toBe(3)});
 test('API detach stops sensor-controlled output',async()=>{await click('power');$('sensor-url').value='https://example.com/sensor';$('api-panel').dispatchEvent(new w.Event('submit',{cancelable:true}));await settle();await change('sensor-auto',true);await click('stop-api');expect($('sensor-auto').checked).toBe(false);expect($('power-label').textContent).toBe('運転を開始')});
 test('invalid sensor response is rejected and not applied',async()=>{await click('power');globalThis.fetch=async()=>({ok:true,json:async()=>({temperature:'very hot'})});$('sensor-url').value='https://example.com/sensor';$('api-panel').dispatchEvent(new w.Event('submit',{cancelable:true}));await settle();expect($('ambient-temp').textContent).toBe('—');expect($('sensor-message').textContent).toContain('取得できません')});
 test('disconnect disables sensor automation and controls',async()=>{await click('power');hardware.device.gatt.disconnect();await settle();expect($('power-label').textContent).toBe('接続して運転');expect($('wave')).toBe(null);expect($('sensor-auto').checked).toBe(false)});
 test('rules save and persist, invalid ordering keeps the editor open',async()=>{w.document.querySelector('[data-open="rules-dialog"]').click();const inputs=$('rule-rows').querySelectorAll('input[aria-label="温度以下"]');inputs[1].value='17';$('rules-form').dispatchEvent(new w.Event('submit',{cancelable:true}));await settle();expect($('rules-dialog').open).toBe(true);expect($('rules-error').textContent).toContain('昇順');inputs[1].value='23';$('rules-form').dispatchEvent(new w.Event('submit',{cancelable:true}));await settle();expect($('rules-dialog').open).toBe(false);expect(JSON.parse(localStorage.getItem('reon-glass-rules'))[1].temperature).toBe(23)});
 test('reduced motion setting persists',async()=>{await change('reduce-motion',true);expect(w.document.body.classList.contains('motion-reduced')).toBe(true);expect(localStorage.getItem('reon-glass-reduced-motion')).toBe('true')});
});
