// 알림 소리를 만들어서 재생합니다. 음원 파일 없이 짧은 차임 소리를 합성합니다.
let ctx = null;

function chime(tone) {
  ctx = ctx || new AudioContext();
  const now = ctx.currentTime;
  // 완료: 올라가는 3음, 실패: 내려가는 2음
  const notes = tone === "fail" ? [523.25, 392.0] : [659.25, 783.99, 1046.5];
  notes.forEach((freq, i) => {
    const start = now + i * 0.16;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.5);
  });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.target === "offscreen" && msg.kind === "play") chime(msg.tone);
});
