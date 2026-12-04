import {test,expect} from 'bun:test';
import {distanceSample,scoreToRatio,calibratedOutput,calibrationSample,validCalibration,estimateCm,median,CALIBRATION,calibratedRssiOutput,rssiSample,validRssiCalibration,validRssiThresholds,rssiThresholds} from '../dist/distance-output.js';
const cal={near:.2,far:.6},at=cm=>cal.near+(cm-80)/80*(cal.far-cal.near);
const label=a=>a.kind==='stop'?'stop':a.kind+a.level;
test('RSSI centers warm 2 and cool 3 on the recorded positions in either direction',()=>{
  const readings=[-54.9,-55,-60,-64.9,-65,-70,-75,-75.1,-80,-85,-85.1];
  const steps=['warm4','warm2','warm2','warm2','stop','stop','stop','cool3','cool3','cool3','cool5'];
  expect(readings.map(rssi=>label(calibratedRssiOutput(rssi,{near:-60,far:-80})))).toEqual(steps);
  expect(readings.map(rssi=>label(calibratedRssiOutput(-140-rssi,{near:-80,far:-60})))).toEqual(steps);
});
test('invalid RSSI calibration or expired samples cannot drive output',()=>{
  for(const c of [{near:-60,far:null},{near:-60,far:-60},{near:-60,far:-62.5},{near:-130,far:-80}]){
    expect(validRssiCalibration(c)).toBe(false);
    expect(calibratedRssiOutput(-60,c)).toBeNull();
  }
  const reading={status:'ready',rssiDbm:-60,receivedAt:3000};
  expect(rssiSample(reading,4999)).toBe(-60);
  for(const now of [2999,5000])expect(rssiSample(reading,now)).toBeNull();
  expect(rssiSample({...reading,status:'missing'},3000)).toBeNull();
  expect(rssiSample({...reading,receivedAt:null},3000)).toBeNull();
});
test('calibration points are 80cm warm 2 and 160cm cool 3',()=>{
  expect(CALIBRATION.near).toEqual({cm:80,kind:'warm',level:2});
  expect(CALIBRATION.far).toEqual({cm:160,kind:'cool',level:3});
});
test('saved RSSI positions use the new thresholds and respect device capabilities',()=>{
  const anchors={warmMax:-50,near:-60,far:-80,coolMax:-96};
  const readings=[-54,-59,-70,-81,-86];
  const levels=['warm4','warm2','stop','cool3','cool5'];
  expect(readings.map(value=>label(calibratedRssiOutput(value,anchors)))).toEqual(levels);
  const caps={warmLevels:1,coolLevels:2};
  expect(readings.map(value=>label(calibratedRssiOutput(value,anchors,caps)))).toEqual(['warm1','warm1','stop','cool2','cool2']);
});
test('manual RSSI thresholds drive the same ranges in either calibration direction',()=>{
  const c={near:-60,far:-80,thresholds:[-52,-63.25,-72.75,-88]};
  const readings=[-51.9,-52,-63.25,-72.75,-73,-88,-88.1];
  const expected=['warm4','warm2','stop','stop','cool3','cool3','cool5'];
  expect(validRssiThresholds(c,c.thresholds)).toBe(true);
  expect(readings.map(value=>label(calibratedRssiOutput(value,c)))).toEqual(expected);
  const reverse={near:c.far,far:c.near,thresholds:c.thresholds.map(value=>-140-value)};
  expect(validRssiThresholds(reverse,reverse.thresholds)).toBe(true);
  expect(readings.map(value=>label(calibratedRssiOutput(-140-value,reverse)))).toEqual(expected);
  for(const thresholds of [[-58,-58,-76,-84],[-62,-56,-75,-85],[-55,-65,-75,-128],[-55,null,-75,-85],[-55,-65,-75]]){
    expect(validRssiThresholds(c,thresholds)).toBe(false);
    expect(rssiThresholds({...c,thresholds})).toEqual([-55,-65,-75,-85]);
  }
  expect(rssiThresholds({near:20,far:-127})).toEqual([20,-16.75,-90.25,-127]);
});
test('80cm is warm 2, 160cm is cool 3 and levels change linearly in between',()=>{
  expect([80,84,96,112,128,144,156,160].map(cm=>label(calibratedOutput(at(cm),cal)))).toEqual(['warm2','warm2','warm1','stop','cool1','cool2','cool3','cool3']);
  expect(estimateCm(at(112),cal)).toBeCloseTo(112);
  expect(estimateCm(at(160),cal)).toBeCloseTo(160);
});
test('outside the calibrated range the endpoint output is kept',()=>{
  for(const r of [0,at(40),at(79)])expect(calibratedOutput(r,cal)).toEqual({kind:'warm',level:2});
  for(const r of [at(161),at(300),1,Infinity])expect(calibratedOutput(r,cal)).toEqual({kind:'cool',level:3});
});
test('calibrated output is monotonic from warm to cool and respects device capabilities',()=>{
  let previous=Infinity;
  for(let r=0;r<=1;r+=.002){const a=calibratedOutput(r,cal),signed=a.kind==='warm'?a.level:a.kind==='cool'?-a.level:0;expect(signed).toBeLessThanOrEqual(previous);previous=signed;}
  expect(calibratedOutput(at(160),cal,{coolLevels:2,warmLevels:1})).toEqual({kind:'cool',level:2});
  expect(calibratedOutput(at(80),cal,{coolLevels:2,warmLevels:1})).toEqual({kind:'warm',level:1});
});
test('missing, reversed or too-close calibration never drives output',()=>{
  for(const c of [null,{},{near:.2,far:null},{near:.6,far:.2},{near:.2,far:.21},{near:-.1,far:.5},{near:.2,far:1.2}]){expect(validCalibration(c)).toBe(false);expect(calibratedOutput(.3,c)).toBeNull();}
  for(const r of [NaN,-1,null,'0.3',undefined])expect(calibratedOutput(r,cal)).toBeNull();
});
test('scores convert to the diagonal ratio independent of the 100-distance setting',()=>{
  expect(scoreToRatio(30,1)).toBeCloseTo(.3);expect(scoreToRatio(60,.5)).toBeCloseTo(.3);
  expect(scoreToRatio(100,.4)).toBe(Infinity);expect(scoreToRatio(0)).toBe(0);
  for(const [s,f] of [[NaN,1],[-1,1],[101,1],[50,0],[50,1.5],[50,NaN]])expect(scoreToRatio(s,f)).toBeNull();
});
test('calibration samples need a fresh, non-held frame with exactly two people',()=>{
  const now=Date.now(),r={fresh:true,score:30,personCount:2,fullScale:.5,timestamp:new Date(now).toISOString()};
  expect(calibrationSample(r,now)).toBeCloseTo(.15);
  for(const bad of [{personCount:1},{personCount:3},{holding:true},{fresh:false},{score:100},{score:NaN},{timestamp:'x'}])expect(calibrationSample({...r,...bad},now)).toBeNull();
  expect(calibrationSample(r,now+5001)).toBeNull();
  expect(median([.3,.1,.2])).toBe(.2);expect(median([.1,.2,.3,.9])).toBeCloseTo(.25);
});
test('invalid scores and expired or inactive readings never drive output',()=>{
  const now=Date.now(),r={fresh:true,score:20,timestamp:new Date(now).toISOString()};
  expect(distanceSample(r,now,now)).toBe(20);
  expect(distanceSample(r,now,now+5001)).toBeNull();
  expect(distanceSample({...r,fresh:false},now,now)).toBeNull();
  expect(distanceSample({...r,timestamp:'invalid'},now,now)).toBeNull();
  expect(distanceSample(r,now,now-1001)).toBeNull();
});
test('held detections preserve the score only until the explicit hold deadline',()=>{
  const now=Date.now(),r={fresh:true,score:20,holding:true,holdRemainingMs:1000,timestamp:new Date(now).toISOString()};
  expect(distanceSample(r,now,now+999)).toBe(20);
  expect(distanceSample(r,now,now+1000)).toBe(100);
});
