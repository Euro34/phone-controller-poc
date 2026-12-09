// Timed samples (round-trip time, packet interval), percentile summary, and a small live graph.

export interface Sample {
	t: number;   // performance.now() when the pong arrived
	v: number;   // ms
}

export interface Summary {
	n: number;
	avg: number;
	p90: number;
	p99: number;
	p999: number;
	max: number;
}

// A percentile is only shown once there are enough samples for it to be real:
// p99.9 from 200 samples would just be the maximum.
const MIN_SAMPLES = { p90: 10, p99: 100, p999: 1000 };
const MAX_SAMPLES = 200_000; // ~2.7 h of pings at 20 Hz, ~55 min of input at 60 Hz; oldest drop off after that

// Nearest-rank percentile on a sorted array
function percentile(sorted: number[], p: number): number {
	return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export class Samples {
	samples: Sample[] = [];
	private cache: Summary | null = null;
	private dirty = false;
	private computedAt = -Infinity;

	add(v: number, t = performance.now()) {
		this.samples.push({ t, v });
		if (this.samples.length > MAX_SAMPLES) this.samples.splice(0, this.samples.length - MAX_SAMPLES);
		this.dirty = true;
	}

	reset() {
		this.samples = [];
		this.cache = null;
	}

	// Sorting every sample is O(n log n): recompute at most twice a second
	summary(now = performance.now()): Summary {
		if (this.cache && (!this.dirty || now - this.computedAt < 500)) return this.cache;
		this.dirty = false;
		this.computedAt = now;
		const n = this.samples.length;
		const sorted = this.samples.map(s => s.v).sort((a, b) => a - b);
		const sum = sorted.reduce((a, b) => a + b, 0);
		this.cache = {
			n,
			avg: n ? sum / n : NaN,
			p90: n >= MIN_SAMPLES.p90 ? percentile(sorted, 0.9) : NaN,
			p99: n >= MIN_SAMPLES.p99 ? percentile(sorted, 0.99) : NaN,
			p999: n >= MIN_SAMPLES.p999 ? percentile(sorted, 0.999) : NaN,
			max: n ? sorted[n - 1] : NaN
		};
		return this.cache;
	}
}

// ---------- graph ----------
const WINDOW_MS = 30_000;
const PAD = { top: 10, right: 92, bottom: 22, left: 50 };
const COLORS = {
	surface: "#1c2128",
	grid: "#30363d",
	axis: "#8b949e",
	text: "#e6e6e6"
};

export interface GraphOptions {
	label: string; // y axis, e.g. "RTT ms"
	empty: string; // shown while there are no samples in the window
	color: string; // the data line
}

// A "nice" axis ceiling: 1, 2, 2.5 or 5 × 10^k
function niceCeil(v: number): number {
	const k = Math.pow(10, Math.floor(Math.log10(v)));
	for (const m of [1, 2, 2.5, 5, 10]) if (m * k >= v) return m * k;
	return 10 * k;
}

export class SampleGraph {
	private ctx: CanvasRenderingContext2D;
	private hoverX: number | null = null;

	constructor(private canvas: HTMLCanvasElement, private data: Samples, private opts: GraphOptions) {
		this.ctx = canvas.getContext("2d")!;
		canvas.addEventListener("pointermove", e => {
			this.hoverX = e.clientX - canvas.getBoundingClientRect().left;
		});
		canvas.addEventListener("pointerleave", () => (this.hoverX = null));
	}

	draw(now = performance.now()) {
		const { canvas, ctx } = this;
		const dpr = window.devicePixelRatio || 1;
		const w = canvas.clientWidth, h = canvas.clientHeight;
		if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);

		const x0 = PAD.left, x1 = w - PAD.right, y0 = PAD.top, y1 = h - PAD.bottom;
		const all = this.data.samples;
		const start = now - WINDOW_MS;
		let first = all.length;
		while (first > 0 && all[first - 1].t >= start) first--;
		const visible = all.slice(first);
		const s = this.data.summary();

		// y scale: 0 → everything visible, including the reference lines
		let top = 1;
		for (const p of visible) top = Math.max(top, p.v);
		for (const v of [s.avg, s.p90, s.p99, s.p999]) if (Number.isFinite(v)) top = Math.max(top, v);
		const yMax = niceCeil(top * 1.05);
		const X = (t: number) => x0 + ((t - start) / WINDOW_MS) * (x1 - x0);
		const Y = (v: number) => y1 - (v / yMax) * (y1 - y0);

		// grid + axes (recessive)
		ctx.font = "11px ui-monospace, Menlo, monospace";
		ctx.lineWidth = 1;
		ctx.textBaseline = "middle";
		for (let i = 0; i <= 4; i++) {
			const v = (yMax / 4) * i, y = Math.round(Y(v)) + 0.5;
			ctx.strokeStyle = COLORS.grid;
			ctx.beginPath();
			ctx.moveTo(x0, y);
			ctx.lineTo(x1, y);
			ctx.stroke();
			ctx.fillStyle = COLORS.axis;
			ctx.textAlign = "right";
			ctx.fillText(String(+v.toFixed(1)), x0 - 6, y);
		}
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		for (let sec = 30; sec >= 0; sec -= 10) {
			ctx.fillText(sec ? `−${sec}s` : "now", X(now - sec * 1000), y1 + 6);
		}
		ctx.save();
		ctx.translate(10, (y0 + y1) / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.textAlign = "center";
		ctx.fillText(this.opts.label, 0, 0);
		ctx.restore();

		// the data line
		ctx.save();
		ctx.beginPath();
		ctx.rect(x0, y0 - 2, x1 - x0, y1 - y0 + 4);
		ctx.clip();
		ctx.strokeStyle = this.opts.color;
		ctx.lineWidth = 2;
		ctx.lineJoin = "round";
		ctx.beginPath();
		visible.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.v)) : ctx.moveTo(X(p.t), Y(p.v))));
		ctx.stroke();
		ctx.restore();

		// reference lines (over the data): dashed, text ink, labeled at the right edge
		const refs = [
			{ name: "p99.9", v: s.p999, dash: [2, 3] },
			{ name: "p99", v: s.p99, dash: [2, 3] },
			{ name: "p90", v: s.p90, dash: [6, 3] },
			{ name: "avg", v: s.avg, dash: [] as number[] }
		].filter(r => Number.isFinite(r.v));
		ctx.strokeStyle = COLORS.axis;
		for (const r of refs) {
			const y = Math.round(Y(r.v)) + 0.5;
			ctx.setLineDash(r.dash);
			ctx.beginPath();
			ctx.moveTo(x0, y);
			ctx.lineTo(x1, y);
			ctx.stroke();
		}
		ctx.setLineDash([]);
		// labels: push apart so close values don't overlap
		// (stack upward from the plot bottom, so they never run into the time axis)
		const labels = refs.map(r => ({ text: `${r.name} ${r.v.toFixed(1)}`, y: Y(r.v) })).sort((a, b) => b.y - a.y);
		let lowest = y1 - 5; // the lowest a label may sit
		for (const l of labels) {
			l.y = Math.min(l.y, lowest);
			lowest = l.y - 13;
		}
		ctx.fillStyle = COLORS.text;
		ctx.textAlign = "left";
		ctx.textBaseline = "middle";
		for (const l of labels) ctx.fillText(l.text, x1 + 6, l.y);

		if (!visible.length) {
			ctx.fillStyle = COLORS.axis;
			ctx.textAlign = "center";
			ctx.fillText(this.opts.empty, (x0 + x1) / 2, (y0 + y1) / 2);
			return;
		}

		// hover: crosshair snaps to the nearest sample, tooltip shows its value
		if (this.hoverX === null || this.hoverX < x0 || this.hoverX > x1) return;
		let best = visible[0];
		for (const p of visible) if (Math.abs(X(p.t) - this.hoverX) < Math.abs(X(best.t) - this.hoverX)) best = p;
		const hx = X(best.t), hy = Y(best.v);
		ctx.strokeStyle = COLORS.axis;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(Math.round(hx) + 0.5, y0);
		ctx.lineTo(Math.round(hx) + 0.5, y1);
		ctx.stroke();
		ctx.fillStyle = this.opts.color;
		ctx.strokeStyle = COLORS.surface;
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.arc(hx, hy, 4, 0, Math.PI * 2);
		ctx.fill();
		ctx.stroke();

		const tip = `${best.v.toFixed(1)} ms  ·  −${((now - best.t) / 1000).toFixed(1)}s`;
		const tw = ctx.measureText(tip).width + 12;
		const tx = Math.min(Math.max(hx - tw / 2, x0), x1 - tw);
		const ty = Math.max(y0, hy - 30);
		ctx.fillStyle = COLORS.surface;
		ctx.strokeStyle = COLORS.grid;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.roundRect(tx, ty, tw, 20, 4);
		ctx.fill();
		ctx.stroke();
		ctx.fillStyle = COLORS.text;
		ctx.textAlign = "left";
		ctx.fillText(tip, tx + 6, ty + 10);
	}
}
