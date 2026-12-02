import {STALE_MS,validDistanceRatio} from './distance-core.js';

// Calibrated mapping: the score measured with 2 people 80cm apart drives warm 2, 160cm drives cool 3.
// Between the two recorded points the signed level (warm +, cool -) changes linearly and is rounded to the
// nearest hardware level; outside the range the endpoint output is kept. Scores are converted to the raw
// measured gap / video diagonal ratio so that changing the "100 distance" setting keeps the calibration.
export const CALIBRATION={near:{cm:80,kind:'warm',level:2},far:{cm:160,kind:'cool',level:3},windowMs:3000,minSamples:2,minGap:.02};
export const RSSI_STALE_MS=2000;
export const RSSI_HOLD_MS=15000;
export const RSSI_CALIBRATION={minSamples:3,minGap:3,limitMinGap:2};
export const RSSI_LIMITS={
  warmMax:{inner:'near',direction:-1,level:4},
  coolMax:{inner:'far',direction:1,level:5},
};
const signedLevel=p=>p.kind==='warm'?p.level:-p.level;
export function scoreToRatio(score,fullScale=1){
  if(!Number.isFinite(score)||score<0||score>100)return null;
  const scale=fullScale??1;if(!Number.isFinite(scale)||scale<.05||scale>1)return null;
  return score>=100?Infinity:score*scale/100;
}
export function validCalibration(c){return !!c&&Number.isFinite(c.near)&&Number.isFinite(c.far)&&c.near>=0&&c.far<=1&&c.far-c.near>=CALIBRATION.minGap;}
export function estimateCm(ratio,c){
  if(!validCalibration(c)||!Number.isFinite(ratio))return null;
  const {near,far}=CALIBRATION;return near.cm+(ratio-c.near)/(c.far-c.near)*(far.cm-near.cm);
}
export function calibratedOutput(ratio,c,capabilities={coolLevels:5,warmLevels:4}){
  if(!validCalibration(c)||typeof ratio!=='number'||Number.isNaN(ratio)||ratio<0)return null;
  return outputAtPosition((ratio-c.near)/(c.far-c.near),capabilities);
}
// Both inputs use 0 for the warm position and 1 for the cool position.
function outputAtPosition(position,capabilities){
  const t=Math.min(1,Math.max(0,position));
  const from=signedLevel(CALIBRATION.near),to=signedLevel(CALIBRATION.far);
  return outputFromLevel(Math.round(from+(to-from)*t),capabilities);
}
function outputFromLevel(n,capabilities){
  if(n===0)return {kind:'stop',level:0};
  const kind=n>0?'warm':'cool',limit=Math.max(1,Math.floor(capabilities?.[kind+'Levels']??5));
  return {kind,level:Math.min(Math.abs(n),limit)};
}
export function validRssiDbm(value){
  return Number.isFinite(value)&&value>=-127&&value<=20;
}
export function validRssiCalibration(c){
  return !!c&&validRssiDbm(c.near)&&validRssiDbm(c.far)&&Math.abs(c.far-c.near)>=RSSI_CALIBRATION.minGap;
}
export function validRssiLimit(c,point){
  const limit=RSSI_LIMITS[point];
  return !!limit&&validRssiCalibration(c)&&validRssiDbm(c[point])
    &&(c[point]-c[limit.inner])*Math.sign(c.far-c.near)*limit.direction>=RSSI_CALIBRATION.limitMinGap;
}
export function rssiSample(reading,now=Date.now(),maxAge=RSSI_STALE_MS){
  if(reading?.status!=='ready'||!validRssiDbm(reading.rssiDbm)||!Number.isFinite(reading.receivedAt))return null;
  const age=now-reading.receivedAt;
  return age>=0&&age<maxAge?reading.rssiDbm:null;
}
export function calibratedRssiOutput(rssi,c,capabilities={coolLevels:5,warmLevels:4}){
  if(!validRssiDbm(rssi)||!validRssiCalibration(c))return null;
  const position=(rssi-c.near)/(c.far-c.near);
  const point=position<0?'warmMax':position>1?'coolMax':null;
  if(point&&validRssiLimit(c,point)){
    const {inner,direction,level}=RSSI_LIMITS[point];
    const fraction=Math.min(1,(rssi-c[inner])/(c[point]-c[inner]));
    const innerLevel=CALIBRATION[inner].level;
    return outputFromLevel(-direction*Math.floor(innerLevel+(level-innerLevel)*fraction),capabilities);
  }
  return outputAtPosition(position,capabilities);
}
export function freshDistanceReading(reading,now=Date.now()){
  const age=now-Date.parse(reading?.timestamp);
  return reading?.fresh===true&&Number.isFinite(age)&&age>=-1000&&age<=STALE_MS;
}
export function calibrationSample(reading,now=Date.now()){
  if(!freshDistanceReading(reading,now)||reading.holding)return null;
  if(reading.targetState)return reading.targetState==='locked'&&validDistanceRatio(reading.distanceRatio)?reading.distanceRatio:null;
  if(reading.personCount!==2)return null;
  const ratio=scoreToRatio(reading.score,reading.fullScale);
  return Number.isFinite(ratio)?ratio:null;
}
export function median(values){const s=[...values].sort((a,b)=>a-b),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;}
export function distanceSample(reading,receivedAt,now=Date.now()){
  if(!freshDistanceReading(reading,now)||!Number.isFinite(reading.score)||reading.score<0||reading.score>100)return null;
  if(reading.holding){
    if(!Number.isFinite(reading.holdRemainingMs)||reading.holdRemainingMs<=0||reading.holdRemainingMs>3000)return null;
    if(now-receivedAt>=reading.holdRemainingMs)return 100;
  }
  return reading.score;
}

export function distanceRatioSample(reading,receivedAt,now=Date.now()){
  const score=distanceSample(reading,receivedAt,now);
  if(score===null)return null;
  if(!reading.targetState)return scoreToRatio(score,reading.fullScale);
  if(reading.targetState!=='locked'||(reading.holding&&now-receivedAt>=reading.holdRemainingMs))return null;
  return validDistanceRatio(reading.distanceRatio)?reading.distanceRatio:null;
}
