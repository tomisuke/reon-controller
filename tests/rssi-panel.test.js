import {afterEach, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {Window} from 'happy-dom';

const originals = Object.getOwnPropertyDescriptors(globalThis);
const globals = ['window', 'document', 'location', 'CustomEvent', 'navigator', 'setTimeout', 'clearTimeout'];
const serviceUuid = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const txUuid = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
let browser;

afterEach(async () => {
  for (const key of globals) {
    if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
    else delete globalThis[key];
  }
  await browser.happyDOM.abort();
});

test('the Controller clears invalid RSSI and retries a dropped BLE connection within the hold window', async () => {
  browser = new Window({url: 'http://localhost:4173', settings: {
    disableCSSFileLoading: true,
    disableJavaScriptFileLoading: true,
    disableJavaScriptEvaluation: true,
  }});
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  browser.document.body.innerHTML = html.split('<body>')[1].split('</body>')[0].replace(/<script[\s\S]*?<\/script>/g, '');
  const timers = new Map();
  const calls = [];
  let connectFailures = 0;
  async function settle() {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  }
  async function runTimer(matches) {
    const [id, timer] = [...timers].find(([, timer]) => matches(timer.ms));
    timers.delete(id);
    timer.callback();
    await settle();
  }
  const characteristic = new browser.EventTarget();
  characteristic.startNotifications = async () => { calls.push('subscribe'); };
  function notify(line) {
    characteristic.value = new DataView(new TextEncoder().encode(line).buffer);
    characteristic.dispatchEvent(new browser.Event('characteristicvaluechanged'));
  }

  const device = new browser.EventTarget();
  device.gatt = {
    connected: false,
    async connect() {
      if (connectFailures > 0) {
        connectFailures--;
        throw new DOMException('Unavailable', 'NetworkError');
      }
      this.connected = true;
      return this;
    },
    disconnect() {
      if (!this.connected) return;
      this.connected = false;
      device.dispatchEvent(new browser.Event('gattserverdisconnected'));
    },
    async getPrimaryService(uuid) {
      expect(uuid).toBe(serviceUuid);
      return {async getCharacteristic(uuid) {
        expect(uuid).toBe(txUuid);
        return characteristic;
      }};
    },
  };

  const replacements = {
    window: browser,
    document: browser.document,
    location: browser.location,
    CustomEvent: browser.CustomEvent,
    navigator: {bluetooth: {async requestDevice(options) {
      expect(options.filters).toEqual([{services: [serviceUuid]}]);
      return device;
    }}},
    setTimeout: (callback, ms) => {
      const id = Symbol();
      timers.set(id, {callback, ms});
      return id;
    },
    clearTimeout: id => timers.delete(id),
  };
  for (const key of globals) Object.defineProperty(globalThis, key, {configurable: true, value: replacements[key]});
  await import('../dist/distance-panel.js');
  const {mountRssiPanel} = await import('../dist/rssi-panel.js');
  const rssiCard = browser.document.getElementById('rssi-section');
  mountRssiPanel(rssiCard);

  const readings = [];
  browser.addEventListener('reon-rssi', event => readings.push(event.detail));
  const button = rssiCard.querySelector('#rssi-connect');
  const output = rssiCard.querySelector('#rssi-value');
  expect(browser.document.getElementById('distance-section').contains(rssiCard)).toBe(false);
  const initialDistance = browser.reonDistance;
  await button.onclick();
  expect(calls).toEqual(['subscribe']);
  expect(browser.reonRssi.status).toBe('waiting');

  notify('D,42,1.8,-62\n');
  expect(output.textContent).toBe('-62 dBm');
  expect(readings.at(-1)).toEqual({status: 'ready', rssiDbm: -62, receivedAt: expect.any(Number)});
  expect(browser.reonDistance).toBe(initialDistance);
  expect(browser.document.getElementById('distance-workspace').hidden).toBe(true);

  notify('D,43,,\n');
  expect(browser.reonRssi).toMatchObject({status: 'missing', rssiDbm: null});
  expect(output.textContent).toBe('—');
  notify('D,44,2.0,-66\n');
  const lastValid = browser.reonRssi;
  const [expiry] = timers.keys();
  notify('D,45,2.0,-128\n');
  expect(browser.reonRssi).toBe(lastValid);
  expect([...timers.keys()]).toEqual([expiry]);
  expect(timers.get(expiry).ms).toBe(2000);
  timers.get(expiry).callback();
  expect(browser.reonRssi).toMatchObject({status: 'stale', rssiDbm: null});

  notify('D,46,1.2,-58\n');
  expect(browser.reonRssi.rssiDbm).toBe(-58);
  connectFailures = 1;
  device.gatt.disconnect();
  expect(browser.reonRssi).toMatchObject({status: 'reconnecting', rssiDbm: null});
  expect(button.textContent).toBe('再接続を中止');
  await settle();
  await runTimer(ms => ms === 500);
  expect(browser.reonRssi).toMatchObject({status: 'waiting', rssiDbm: null});
  expect(calls).toEqual(['subscribe', 'subscribe']);
  notify('D,47,1.2,-59\n');
  expect(browser.reonRssi.rssiDbm).toBe(-59);

  connectFailures = 10;
  device.gatt.disconnect();
  await settle();
  await runTimer(ms => ms > 500 && ms <= 15000);
  expect(browser.reonRssi).toMatchObject({status: 'disconnected', rssiDbm: null});
  expect(button.textContent).toBe('Bに接続');
  expect(timers.size).toBe(0);

  connectFailures = 0;
  await button.onclick();
  notify('D,48,1.2,-58\n');
  await button.onclick();
  expect(browser.reonRssi).toMatchObject({status: 'disconnected', rssiDbm: null});
  expect(timers.size).toBe(0);
});
