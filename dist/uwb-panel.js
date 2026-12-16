import {bluetoothProblem} from './bluetooth-environment.js';
import {bluetoothStep as connectionStep} from './bluetooth-retry.js';
import {STOP} from './reon-fleet.js';

export const UWB_SERVICE = '30db3b4e-aae0-4f1e-8884-1f68bdde7b9e';
export const UWB_DISTANCE = '30db3b4e-aae0-4f1e-8884-1f68bdde7b9f';
export const UWB_STALE_MS = 2000;
const MISSING_MM = 0xffff;

export const UWB_OUTPUTS = new Map([['stop', STOP]]);
for (const [kind, max] of [['warm', 4], ['cool', 5]]) {
  for (let level = 1; level <= max; level++) UWB_OUTPUTS.set(`${kind}:${level}`, {kind, level});
}
export const UWB_DEFAULT_OUTPUTS = {near: 'warm:4', fromNear: 'stop', fromFar: 'stop', far: 'cool:5'};

export function validUwbSettings(settings) {
  const validCm = cm => Number.isFinite(cm) && cm >= 0 && cm <= 6553.4 && Math.round(cm * 10) / 10 === cm;
  return !!settings && validCm(settings.nearCm) && validCm(settings.farCm) && settings.nearCm < settings.farCm &&
    Object.keys(UWB_DEFAULT_OUTPUTS).every(rule => UWB_OUTPUTS.has(settings.outputs?.[rule]));
}

export function migrateUwbSettings(legacy) {
  const settings = {nearCm: legacy?.warmCm, farCm: legacy?.coolCm, outputs: UWB_DEFAULT_OUTPUTS, includeEdges: true};
  return validUwbSettings(settings) ? settings : null;
}

export function uwbRule(cm, side, {nearCm, farCm, includeEdges}) {
  if (cm < nearCm || (includeEdges && cm === nearCm)) return 'near';
  if (cm > farCm || (includeEdges && cm === farCm)) return 'far';
  if (side === 'near') return 'fromNear';
  if (side === 'far') return 'fromFar';
  return 'stop';
}

export function uwbAction(rule, settings) {
  return rule === 'stop' ? STOP : UWB_OUTPUTS.get(settings.outputs[rule]);
}

export function mountUwbPanel(root, onReading) {
  const button = root.querySelector('#uwb-connect');
  const output = root.querySelector('#uwb-value');
  const status = root.querySelector('#uwb-status');
  let device, characteristic, request, timer, lastSequence;

  function publish(state, message, distanceCm = null) {
    output.textContent = distanceCm === null ? '—' : `${distanceCm.toFixed(1)} cm`;
    if (status.textContent !== message) status.textContent = message;
    onReading({status: state, distanceCm, receivedAt: Date.now()});
  }

  function waitForReading() {
    clearTimeout(timer);
    timer = setTimeout(() => publish('stale', 'iPhoneからの更新が途切れました'), UWB_STALE_MS);
  }

  function onValue(event) {
    if (event.target !== characteristic || !device?.gatt.connected) return;
    const value = characteristic.value;
    if (value?.byteLength !== 4) return;
    const sequence = value.getUint16(0, true);
    if (lastSequence !== undefined) {
      const advance = (sequence - lastSequence + 65536) % 65536;
      if (advance === 0 || advance >= 32768) return;
    }
    lastSequence = sequence;
    const mm = value.getUint16(2, true);
    waitForReading();
    if (mm === MISSING_MM) publish('missing', 'iPhoneで距離を取得できません');
    else publish('ready', '受信中', mm / 10);
  }

  function disconnect(message = '未接続') {
    request?.abort();
    request = null;
    clearTimeout(timer);
    characteristic?.removeEventListener('characteristicvaluechanged', onValue);
    characteristic = null;
    const previous = device;
    device = null;
    lastSequence = undefined;
    previous?.removeEventListener('gattserverdisconnected', onDisconnected);
    if (previous?.gatt.connected) previous.gatt.disconnect();
    button.disabled = false;
    button.textContent = 'iPhone UWBに接続';
    publish('disconnected', message);
  }

  function onDisconnected(event) {
    if (event.target === device) disconnect('iPhoneとの接続が切れました');
  }

  button.onclick = async () => {
    if (device?.gatt.connected && !request) {
      disconnect();
      return;
    }
    if (request) return;
    const problem = bluetoothProblem();
    if (problem) {
      publish('error', problem);
      return;
    }
    const attempt = new AbortController();
    request = attempt;
    const step = (operation, discard) => connectionStep(operation, attempt.signal, discard);
    const expiry = () => attempt.abort(new DOMException('Bluetooth connection timed out', 'TimeoutError'));
    let deadline;
    button.disabled = true;
    publish('connecting', '一覧から送信側のiPhoneを選択');
    try {
      // Keep the chooser tied to the initiating click and let the user close it.
      const selected = await step(() => navigator.bluetooth.requestDevice({filters: [{services: [UWB_SERVICE]}]}));
      attempt.signal.throwIfAborted();
      device = selected;
      device.addEventListener('gattserverdisconnected', onDisconnected);
      deadline = setTimeout(expiry, 15000);
      const server = await step(() => selected.gatt.connect(), late => {
        if (device !== selected || request === attempt) late.disconnect();
      });
      const service = await step(() => server.getPrimaryService(UWB_SERVICE));
      const notify = await step(() => service.getCharacteristic(UWB_DISTANCE));
      attempt.signal.throwIfAborted();
      characteristic = notify;
      publish('waiting', 'iPhoneからの距離通知を待っています');
      waitForReading();
      notify.addEventListener('characteristicvaluechanged', onValue);
      await step(() => notify.startNotifications());
      attempt.signal.throwIfAborted();
      button.textContent = '接続を解除';
      button.disabled = false;
    } catch (error) {
      if (request !== attempt) return;
      const message = !device && error.name === 'NotFoundError' ? 'iPhoneが選択されませんでした'
        : error.name === 'TimeoutError' ? 'iPhoneへの接続が時間切れになりました'
        : `iPhoneに接続できませんでした（${error.name}）`;
      disconnect(message);
    } finally {
      clearTimeout(deadline);
      if (request === attempt) request = null;
    }
  };
  window.addEventListener('pagehide', () => disconnect());
}
