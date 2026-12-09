import {bluetoothProblem} from './bluetooth-environment.js';
import {bluetoothStep as connectionStep, selectBluetoothDevice} from './bluetooth-retry.js';
import {RSSI_HOLD_MS, RSSI_STALE_MS, validRssiDbm} from './distance-output.js?v=20261209-rssi3';

const UART_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const UART_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const RECONNECT_DELAY_MS = 500;
const decoder = new TextDecoder();

function parseRssi(value) {
  if (!value) return;
  const line = decoder.decode(value);
  const match = /^D,(\d{1,5}),[^,\r\n]*,(-?\d{1,3})?\r?\n$/.exec(line);
  if (!match || match[0].length !== line.length || Number(match[1]) > 65535) return;
  if (match[2] === undefined) return null;
  const rssi = Number(match[2]);
  if (validRssiDbm(rssi)) return rssi;
}

export function mountRssiPanel(root) {
  const button = root.querySelector('#rssi-connect');
  const output = root.querySelector('#rssi-value');
  const status = root.querySelector('#rssi-status');
  let device, tx, timeout, connection;
  let lastValidAt = null, recoverUntil = null;

  function publish(state, message, rssiDbm = null, receivedAt = null) {
    const reading = Object.freeze({status: state, rssiDbm, receivedAt});
    output.textContent = rssiDbm === null ? '—' : `${rssiDbm} dBm`;
    if (status.textContent !== message) status.textContent = message;
    window.reonRssi = reading;
    window.dispatchEvent(new CustomEvent('reon-rssi', {detail: reading}));
  }

  function waitForNextValue() {
    clearTimeout(timeout);
    timeout = setTimeout(() => publish('stale', 'Bからの更新が途切れました'), RSSI_STALE_MS);
  }

  function onValue(event) {
    if (event.target !== tx || !device?.gatt.connected) return;
    const rssi = parseRssi(tx.value);
    if (rssi === undefined) return;
    waitForNextValue();
    const receivedAt = Date.now();
    if (rssi === null) publish('missing', 'BはAの電波を受信していません', null, receivedAt);
    else {
      lastValidAt = receivedAt;
      recoverUntil = null;
      publish('ready', '受信中', rssi, receivedAt);
    }
  }

  function clearNotifications() {
    clearTimeout(timeout);
    tx?.removeEventListener('characteristicvaluechanged', onValue);
    tx = null;
  }

  function clearConnection() {
    connection?.abort();
    connection = null;
    clearNotifications();
    device?.removeEventListener('gattserverdisconnected', onDisconnected);
    const previous = device;
    device = null;
    lastValidAt = recoverUntil = null;
    previous?.gatt.disconnect();
    button.disabled = false;
    button.textContent = 'Bに接続';
  }

  async function subscribe(selected, request, onWaiting) {
    const step = (operation, discard) => connectionStep(operation, request.signal, discard);
    const server = await step(() => selected.gatt.connect(), late => {
      if (device !== selected || connection === request) late.disconnect();
    });
    const service = await step(() => server.getPrimaryService(UART_SERVICE));
    tx = await step(() => service.getCharacteristic(UART_TX));
    onWaiting?.();
    tx.addEventListener('characteristicvaluechanged', onValue);
    await step(() => tx.startNotifications());
    request.signal.throwIfAborted();
    if (!selected.gatt.connected) throw new DOMException('B disconnected', 'NetworkError');
  }

  function onDisconnected(event) {
    if (event.target !== device || device.gatt.connected || connection) return;
    clearNotifications();
    recoverUntil ??= (lastValidAt ?? Date.now()) + RSSI_HOLD_MS;
    void reconnect(device, recoverUntil);
  }

  async function reconnect(selected, deadline) {
    const request = new AbortController();
    const {signal} = request;
    connection = request;
    const expire = () => request.abort(new DOMException('Bluetooth recovery timed out', 'TimeoutError'));
    const expiry = setTimeout(expire, Math.max(0, deadline - Date.now()));
    let delay;
    button.textContent = '再接続を中止';
    publish('reconnecting', 'Bに再接続中…');
    try {
      while (Date.now() < deadline) {
        try {
          await subscribe(selected, request);
          if (Date.now() >= deadline) break;
          if (window.reonRssi.status === 'reconnecting') publish('waiting', 'Bに再接続しました。通知を待っています');
          button.textContent = '接続を解除';
          waitForNextValue();
          connection = null;
          return;
        } catch (error) {
          if (signal.aborted) throw error;
          clearNotifications();
          if (selected.gatt.connected) selected.gatt.disconnect();
        }
        await connectionStep(() => new Promise(resolve => { delay = setTimeout(resolve, RECONNECT_DELAY_MS); }), signal);
      }
    } catch {
      // Expiration and manual cancellation both end this recovery.
    } finally {
      clearTimeout(expiry);
      clearTimeout(delay);
      if (connection === request) {
        clearConnection();
        publish('disconnected', 'Bとの再接続ができませんでした');
      }
    }
  }

  button.onclick = async () => {
    if (device) {
      clearConnection();
      publish('disconnected', '未接続');
      return;
    }

    const problem = bluetoothProblem();
    if (problem) {
      publish('error', problem);
      return;
    }
    const request = new AbortController();
    const {signal} = request;
    connection = request;
    button.disabled = true;
    publish('connecting', '一覧から StickS3-B を選択');
    const expire = () => request.abort(new DOMException('Bluetooth operation timed out', 'TimeoutError'));
    let deadline;
    try {
      const selected = await selectBluetoothDevice({filters: [{services: [UART_SERVICE]}]}, signal);
      if (signal.aborted) return;
      device = selected;
      device.addEventListener('gattserverdisconnected', onDisconnected);
      deadline = setTimeout(expire, 15000);
      await subscribe(selected, request, () => publish('waiting', 'Bからの通知を待っています'));
      button.textContent = '接続を解除';
      button.disabled = false;
      waitForNextValue();
    } catch (error) {
      if (connection !== request) return;
      const selectionCancelled = !device && error.name === 'NotFoundError';
      clearConnection();
      if (selectionCancelled) {
        publish('disconnected', 'StickS3-Bを選択してください');
      } else if (error.name === 'ChooserBusyError') {
        publish('error', '先に開いたBluetooth選択画面を閉じてください');
      } else if (error.name === 'TimeoutError') {
        publish('error', 'Bへの接続が時間切れになりました');
      } else {
        publish('error', `Bに接続できませんでした（${error.name}）`);
      }
    } finally {
      clearTimeout(deadline);
      if (connection === request) connection = null;
    }
  };

  window.addEventListener('pagehide', () => {
    clearConnection();
    publish('disconnected', '未接続');
  });
  publish('disconnected', '未接続');
}
