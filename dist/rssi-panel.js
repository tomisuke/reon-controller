import {bluetoothProblem} from './bluetooth-environment.js';
import {RSSI_STALE_MS, validRssiDbm} from './distance-output.js';
import {bluetoothStep, bluetoothTimeout, selectBluetoothDevice} from './bluetooth-retry.js';

const UART_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const UART_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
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
    if (rssi === null) publish('missing', 'BはAの電波を受信していません', null, Date.now());
    else publish('ready', '受信中', rssi, Date.now());
  }

  function clearConnection() {
    connection?.abort();
    connection = null;
    clearTimeout(timeout);
    tx?.removeEventListener('characteristicvaluechanged', onValue);
    device?.removeEventListener('gattserverdisconnected', onDisconnected);
    const previous = device;
    device = tx = null;
    previous?.gatt.disconnect();
    button.disabled = false;
    button.textContent = 'Bに接続';
  }

  function onDisconnected(event) {
    if (event.target !== device || device.gatt.connected) return;
    clearConnection();
    publish('disconnected', 'Bとの接続が切れました');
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
    let handshake;
    try {
      const selected = await selectBluetoothDevice({filters: [{services: [UART_SERVICE]}]}, signal);
      if (signal.aborted) return;
      device = selected;
      device.addEventListener('gattserverdisconnected', onDisconnected);
      handshake = bluetoothTimeout(signal, 15000);
      const step = (operation, discard) => bluetoothStep(operation, handshake.signal, discard);
      const server = await step(() => selected.gatt.connect(), late => {
        if (device !== selected || connection === request) late.disconnect();
      });
      const service = await step(() => server.getPrimaryService(UART_SERVICE));
      const characteristic = await step(() => service.getCharacteristic(UART_TX));

      tx = characteristic;
      publish('waiting', 'Bからの通知を待っています');
      tx.addEventListener('characteristicvaluechanged', onValue);
      await step(() => characteristic.startNotifications());
      if (signal.aborted) return;
      button.textContent = '接続を解除';
      button.disabled = false;
      waitForNextValue();
    } catch (error) {
      if (signal.aborted) return;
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
      handshake?.clear();
      if (connection === request) connection = null;
    }
  };

  window.addEventListener('pagehide', () => {
    clearConnection();
    publish('disconnected', '未接続');
  });
  publish('disconnected', '未接続');
}
