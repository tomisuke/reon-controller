function formatDistribution(rows, field) {
  const values = rows.map(row => row[field]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return '—';
  function percentile(p) {
    const index = (values.length - 1) * p;
    const lower = Math.floor(index);
    return (values[lower] + (values[Math.ceil(index)] - values[lower]) * (index - lower)).toFixed(1);
  }
  return `${percentile(.5)}（${percentile(.1)}〜${percentile(.9)}）`;
}

function runsToCsv(runs) {
  const lines = [
    'run,distance_cm,condition,started_at_utc,duration_ms,elapsed_ms,observed_at_utc,status,raw_dbm,smoothed_dbm',
  ];
  for (const run of runs) {
    // The condition is the only arbitrary text opened by spreadsheet programs.
    const condition = /^[\s]*[=+\-@]/u.test(run.condition) ? "'" + run.condition : run.condition;
    const prefix = [
      run.id, run.distance, '"' + condition.replaceAll('"', '""') + '"',
      new Date(run.startedAt).toISOString(), run.durationMs,
    ].join(',');
    for (const {at, status, raw, filtered} of run.rows) {
      lines.push([prefix, at - run.startedAt, new Date(at).toISOString(), status, raw, filtered].join(','));
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function mountRssiLogger(root, hasSignal) {
  const form = root.querySelector('form');
  const fields = form.querySelector('fieldset');
  const [distance, duration, condition] = fields.querySelectorAll('input');
  const start = form.querySelector('[type="submit"]');
  const stop = root.querySelector('#rssi-log-stop');
  const download = root.querySelector('#rssi-log-download');
  const status = root.querySelector('#rssi-log-status');
  const results = root.querySelector('#rssi-log-results');
  const table = root.querySelector('#rssi-log-runs');
  const runs = [];
  let active = null;
  let timer;

  function finish(at) {
    const run = active;
    if (!run) return;
    clearInterval(timer);
    active = null;
    run.durationMs = at - run.startedAt;
    run.rows.push({at, status: 'end'});
    runs.push(run);
    const valid = run.rows.filter(row => Number.isFinite(row.raw)).length;
    const missing = run.rows.filter(row => row.status === 'missing').length;
    const row = table.insertRow();
    for (const value of [
      `${run.distance} cm${run.condition ? ' / ' + run.condition : ''}`,
      `${(run.durationMs / 1000).toFixed(1)}秒 / 有効${valid}件・欠測${missing}件`,
      formatDistribution(run.rows, 'raw'), formatDistribution(run.rows, 'filtered'),
    ]) row.insertCell().textContent = value;
    results.hidden = false;
    fields.disabled = start.disabled = false;
    stop.disabled = true;
    download.disabled = false;
    status.textContent = `${run.distance} cm の計測終了（${runs.length}回分）`;
  }

  form.onsubmit = event => {
    event.preventDefault();
    if (active || !form.reportValidity()) return;
    if (!hasSignal()) {
      status.textContent = 'StickS3-Bに接続し、RSSIが表示されてから計測してください。';
      return;
    }
    const startedAt = Date.now();
    active = {
      id: runs.length + 1, distance: distance.valueAsNumber, condition: condition.value.trim(),
      startedAt, deadline: startedAt + duration.valueAsNumber * 1000,
      rows: [{at: startedAt, status: 'start'}],
    };
    fields.disabled = start.disabled = true;
    stop.disabled = false;
    function updateProgress() {
      const seconds = Math.ceil((active.deadline - Date.now()) / 1000);
      if (seconds <= 0) finish(active.deadline);
      else status.textContent = `${active.distance} cm を計測中（残り${seconds}秒）`;
    }
    updateProgress();
    timer = setInterval(updateProgress, 1000);
  };

  stop.onclick = () => {
    if (active) finish(Math.min(Date.now(), active.deadline));
  };
  download.onclick = () => {
    const url = URL.createObjectURL(new Blob([runsToCsv(runs)], {type: 'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `reon-rssi-${new Date(Date.now()).toISOString().slice(0, 19).replaceAll(':', '-')}.csv`;
    root.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (reading, raw, filtered) => {
    if (!active || !reading) return;
    const now = Date.now();
    if (now >= active.deadline) {
      finish(active.deadline);
      return;
    }
    const at = reading.receivedAt ?? now;
    if (at < active.startedAt) return;
    active.rows.push({at, status: reading.status, raw, filtered});
  };
}
