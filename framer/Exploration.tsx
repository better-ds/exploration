import * as React from "react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { addPropertyControls, ControlType, RenderTarget } from "framer"

/*
 * Exploration — a live feed of images, GIFs and videos published from a GitHub repo.
 * Drop files into the repo's media/ folder; GitHub Actions builds manifest.json on GitHub Pages;
 * this component reads it at runtime, so new work appears without republishing the Framer site.
 */

// ---------------------------------------------------------------- types & defaults

type Item = {
	id: string
	type: "image" | "video"
	title: string
	tags: string[]
	date?: string
	width: number
	height: number
	density?: number
	color?: string | null
	thumb: string
	thumbWidth?: number
	src: string
	srcWidth?: number
	preview?: string
	audio?: boolean
}

type Feed = { status: "loading" | "ready" | "error" | "demo"; items: Item[]; tags: string[]; error?: string }
type Rect = { x: number; y: number; w: number; h: number }

const COLORS = {
	text: "rgb(33, 33, 33)",
	muted: "rgb(135, 135, 135)",
	caption: "rgb(110, 110, 110)",
	pill: "rgb(237, 237, 237)",
	pillText: "rgb(120, 120, 120)",
	icon: "rgb(217, 217, 217)",
	tile: "rgb(240, 240, 240)",
	overlay: "rgb(255, 255, 255)",
}
const LAYOUT = {
	paddingTop: 48,
	stickyTop: 80,
	gap: 10,
	rowGap: 30,
	columns: 3,
	columnsTablet: 2,
	phoneWidth: 790,
	sidebarMinWidth: 960,
	tileAspect: "1",
	tileFit: "cover",
	sourceGap: 40,
}
const LIGHTBOX = { padding: 40, upscale: true, caption: true }
const LABELS = {
	tags: "Tags:",
	all: "All",
	grid: "Grid",
	source: "Source ratio",
	close: "Close",
	soundOn: "Sound on",
	soundOff: "Sound off",
	empty: "Nothing here yet.",
}

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)"
const FALLBACK_FONT = '"Söhne", "Inter", -apple-system, BlinkMacSystemFont, sans-serif'
const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect
const slug = (t: string) => t.toLowerCase().trim().replace(/\s+/g, "-")

// ---------------------------------------------------------------- demo content (shown until a Feed URL is set)

function svg(w: number, h: number, bg: string, body: string) {
	return "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '"><rect width="100%" height="100%" fill="' + bg + '"/>' + body + '</svg>')
}
function demoItem(id: string, title: string, tags: string[], w: number, h: number, bg: string, body: string): Item {
	const src = svg(w, h, bg, body)
	return { id, type: "image", title, tags, width: w, height: h, color: bg, thumb: src, src }
}
const DEMO_ITEMS: Item[] = [
	demoItem("d1", "Demo — set the Feed URL", ["Illustration"], 1200, 1200, "#f4f4f4", '<circle cx="600" cy="520" r="190" fill="none" stroke="#9a9a9a" stroke-width="3"/><path d="M330 1200 C360 860 440 760 600 740 C760 760 840 860 870 1200" fill="none" stroke="#9a9a9a" stroke-width="3"/>'),
	demoItem("d2", "Packaging study", ["Branding", "Packaging"], 1600, 1200, "#ececec", '<rect x="560" y="180" width="480" height="840" rx="24" fill="#fff"/><text x="800" y="560" text-anchor="middle" font-family="sans-serif" font-size="64" fill="#222">sample</text>'),
	demoItem("d3", "Symbol", ["Branding"], 1200, 1200, "#0b0b0b", '<g fill="#fff"><circle cx="390" cy="600" r="70"/><circle cx="810" cy="600" r="70"/><circle cx="500" cy="420" r="70"/><circle cx="700" cy="420" r="70"/><circle cx="500" cy="780" r="70"/><circle cx="700" cy="780" r="70"/><rect x="450" y="555" width="300" height="90" rx="45"/></g>'),
	demoItem("d4", "Motion research", ["Motion"], 1920, 1080, "#e2e2e2", '<g fill="#111">' + Array.from({ length: 24 }, (_, i) => '<rect x="' + (360 + i * 50) + '" y="' + (540 - (40 + ((i * 37) % 160))) + '" width="14" height="' + (80 + ((i * 37) % 160) * 2) + '"/>').join("") + '</g>'),
	demoItem("d5", "Type specimen", ["Art Direction"], 1080, 1350, "#f7f7f7", '<text x="540" y="740" text-anchor="middle" font-family="serif" font-size="420" fill="#1b1b1b">Aa</text>'),
	demoItem("d6", "Render test", ["CGI"], 1400, 1400, "#dfe3e8", '<g transform="translate(700 700) rotate(45)"><rect x="-420" y="-70" width="840" height="140" fill="#5d8a4a"/><rect x="-70" y="-420" width="140" height="840" fill="#4f7a3e"/></g>'),
]
const DEMO_FEED: Feed = { status: "demo", items: DEMO_ITEMS, tags: ["Art Direction", "Branding", "CGI", "Illustration", "Motion", "Packaging"] }

// ---------------------------------------------------------------- helpers

function manifestUrl(input: string) {
	const url = input.trim()
	if (!url) return ""
	if (/\.json($|\?)/i.test(url)) return url
	return url.replace(/\/?$/, "/") + "manifest.json"
}

function fitRect(item: Item, vp: { w: number; h: number }, padding: number, upscale: boolean): Rect {
	const small = vp.w < 640
	const padX = small ? 10 : padding
	const padY = small ? 56 : Math.max(padding, 48)
	const s0 = Math.min((vp.w - padX * 2) / item.width, (vp.h - padY * 2) / item.height)
	const s = upscale ? s0 : Math.min(s0, 1 / (item.density || 1))
	const w = Math.round(item.width * s)
	const h = Math.round(item.height * s)
	return { x: Math.round((vp.w - w) / 2), y: Math.round((vp.h - h) / 2), w, h }
}

/** Transform + clip that make the full-size stage look exactly like the tile it came from. */
function flightFrame(t: DOMRect, f: Rect, fit: string) {
	const s = fit === "contain" ? Math.min(t.width / f.w, t.height / f.h) : Math.max(t.width / f.w, t.height / f.h)
	const tx = t.left + t.width / 2 - (f.x + f.w / 2)
	const ty = t.top + t.height / 2 - (f.y + f.h / 2)
	const ix = Math.max(0, (f.w - t.width / s) / 2)
	const iy = Math.max(0, (f.h - t.height / s) / 2)
	return { transform: "translate(" + tx + "px, " + ty + "px) scale(" + s + ")", clipPath: "inset(" + iy + "px " + ix + "px " + iy + "px " + ix + "px)" }
}

const CSS = [
	".xpl-btn{all:unset;box-sizing:border-box;cursor:pointer;font:inherit;letter-spacing:inherit;line-height:inherit;transition:color .2s ease,background-color .2s ease}",
	".xpl-btn:hover{color:var(--xpl-text)!important}",
	".xpl-btn:focus-visible,.xpl-tile:focus-visible{outline:1px solid var(--xpl-text);outline-offset:3px}",
	".xpl-tile{cursor:zoom-in;-webkit-tap-highlight-color:transparent;outline:none}",
	".xpl-fade{animation:xpl-in .5s ease both}",
	"@keyframes xpl-in{from{opacity:0}to{opacity:1}}",
	"@media (prefers-reduced-motion:reduce){.xpl-fade{animation:none}}",
].join("\n")

// ---------------------------------------------------------------- media (lazy)

function Media(props: { item: Item; fit: string; sizes: string; isStatic: boolean; hidden?: boolean }) {
	const { item, fit, sizes, isStatic } = props
	const ref = useRef<HTMLDivElement>(null)
	const imgRef = useRef<HTMLImageElement>(null)
	const videoRef = useRef<HTMLVideoElement>(null)
	const [near, setNear] = useState(isStatic)
	const [visible, setVisible] = useState(false)
	const [loaded, setLoaded] = useState(false)
	const [playing, setPlaying] = useState(false)

	// Load once the tile is within ~1 screen of the viewport
	useEffect(() => {
		if (near) return
		const el = ref.current
		if (!el || typeof IntersectionObserver === "undefined") return setNear(true)
		const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "900px 0px" })
		io.observe(el)
		return () => io.disconnect()
	}, [near])

	// Videos only play while on screen
	useEffect(() => {
		if (item.type !== "video" || isStatic) return
		const el = ref.current
		if (!el || typeof IntersectionObserver === "undefined") return
		const io = new IntersectionObserver((entries) => setVisible(entries[entries.length - 1].intersectionRatio > 0.05), { threshold: [0, 0.05, 0.5] })
		io.observe(el)
		return () => io.disconnect()
	}, [item.type, isStatic])

	useEffect(() => {
		const v = videoRef.current
		if (!v) return
		if (visible) v.play()?.catch(() => {})
		else v.pause()
	}, [visible, near])

	useEffect(() => {
		if (imgRef.current?.complete && imgRef.current.naturalWidth) setLoaded(true)
	}, [near])

	const fill: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: fit as any, display: "block", transition: "opacity .5s ease" }
	const srcSet = item.type === "image" && item.src && item.src !== item.thumb && item.thumbWidth ? item.thumb + " " + item.thumbWidth + "w, " + item.src + " " + (item.srcWidth || item.width) + "w" : undefined

	return (
		<div ref={ref} style={{ position: "absolute", inset: 0 }}>
			{near && <img ref={imgRef} src={item.thumb} srcSet={srcSet} sizes={srcSet ? sizes : undefined} alt={item.title || ""} decoding="async" draggable={false} onLoad={() => setLoaded(true)} style={{ ...fill, opacity: loaded ? 1 : 0 }} />}
			{near && item.type === "video" && !isStatic && (
				<video ref={videoRef} src={item.preview || item.src} muted loop playsInline preload="metadata" onPlaying={() => setPlaying(true)} style={{ ...fill, opacity: playing ? 1 : 0 }} />
			)}
		</div>
	)
}

function Caption(props: { item: Item; colors: typeof COLORS; pillSize: number; onTag: (t: string) => void }) {
	const { item, colors, pillSize, onTag } = props
	if (!item.title && !item.tags.length) return null
	return (
		<figcaption style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginTop: 10, color: colors.caption }}>
			<span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{item.title}</span>
			<span style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6, flexShrink: 0, maxWidth: "60%" }}>
				{item.tags.map((t) => (
					<button key={t} className="xpl-btn" onClick={() => onTag(t)} style={{ background: colors.pill, color: colors.pillText, fontSize: pillSize, lineHeight: 1, padding: "4px 7px 4px", borderRadius: 3, whiteSpace: "nowrap" }}>
						{t}
					</button>
				))}
			</span>
		</figcaption>
	)
}

function ViewIcon({ kind, color }: { kind: "grid" | "source"; color: string }) {
	return (
		<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style={{ display: "block", flexShrink: 0 }}>
			{kind === "grid" ? (
				<g fill={color}>
					<rect x="0" y="0" width="8" height="8" rx="1.5" />
					<rect x="10" y="0" width="8" height="8" rx="1.5" />
					<rect x="0" y="10" width="8" height="8" rx="1.5" />
					<rect x="10" y="10" width="8" height="8" rx="1.5" />
				</g>
			) : (
				<rect width="18" height="18" rx="2" fill={color} />
			)}
		</svg>
	)
}

// ---------------------------------------------------------------- lightbox

function Lightbox(props: {
	items: Item[]
	start: number
	getTile: (id: string) => HTMLElement | undefined
	onClose: () => void
	colors: typeof COLORS
	fontStyle: React.CSSProperties
	labels: typeof LABELS
	opts: typeof LIGHTBOX
	tileFit: string
	pillSize: number
}) {
	const { items, getTile, colors, labels, opts, fontStyle, tileFit, pillSize } = props
	const [index, setIndex] = useState(props.start)
	const item = items[index]
	const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight })
	const [fullLoaded, setFullLoaded] = useState(false)
	const [videoReady, setVideoReady] = useState(false)
	const [muted, setMuted] = useState(true)
	const stageRef = useRef<HTMLDivElement>(null)
	const overlayRef = useRef<HTMLDivElement>(null)
	const chromeRef = useRef<HTMLDivElement>(null)
	const videoRef = useRef<HTMLVideoElement>(null)
	const closeRef = useRef<HTMLButtonElement>(null)
	const closing = useRef(false)
	const first = useRef(true)
	const touch = useRef<{ x: number; y: number } | null>(null)
	const reduce = useMemo(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches, [])
	const rect = fitRect(item, vp, opts.padding, opts.upscale)

	// Lock page scroll while open
	useEffect(() => {
		const html = document.documentElement
		const sbw = window.innerWidth - html.clientWidth
		const prev = { overflow: html.style.overflow, pr: document.body.style.paddingRight }
		html.style.overflow = "hidden"
		if (sbw > 0) document.body.style.paddingRight = sbw + "px"
		const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight })
		window.addEventListener("resize", onResize)
		closeRef.current?.focus({ preventScroll: true })
		overlayRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduce ? 150 : 420, easing: "ease", fill: "both" })
		chromeRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: reduce ? 0 : 280, easing: "ease", fill: "both" })
		return () => {
			html.style.overflow = prev.overflow
			document.body.style.paddingRight = prev.pr
			window.removeEventListener("resize", onResize)
		}
	}, [])

	// Hide the source tile so the piece appears to lift off the page
	useEffect(() => {
		const el = getTile(item.id)
		if (el) el.style.visibility = "hidden"
		return () => {
			if (el) el.style.visibility = ""
		}
	}, [item.id])

	// Fly from the tile on open, cross-fade when navigating
	useIsoLayoutEffect(() => {
		const stage = stageRef.current
		if (!stage) return
		if (first.current) {
			first.current = false
			const t = getTile(item.id)?.getBoundingClientRect()
			if (t && t.width > 0 && !reduce) {
				stage.animate([flightFrame(t, rect, tileFit), { transform: "none", clipPath: "inset(0px 0px 0px 0px)" }], { duration: 620, easing: EASE, fill: "both" })
				return
			}
		}
		stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduce ? 120 : 280, easing: "ease", fill: "both" })
	}, [item.id])

	useEffect(() => {
		if (videoRef.current) videoRef.current.muted = muted
	}, [muted, item.id])

	const close = useCallback(() => {
		if (closing.current) return
		closing.current = true
		const stage = stageRef.current
		const t = getTile(item.id)?.getBoundingClientRect()
		const inView = !!t && t.width > 0 && t.bottom > 0 && t.top < window.innerHeight
		const dur = reduce ? 150 : 480
		overlayRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing: "ease", fill: "both" })
		chromeRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "ease", fill: "both" })
		const anim =
			stage && inView && !reduce
				? stage.animate([{ transform: "none", clipPath: "inset(0px 0px 0px 0px)" }, flightFrame(t!, rect, tileFit)], { duration: dur, easing: EASE, fill: "both" })
				: stage?.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(0.97)" }], { duration: 220, easing: "ease", fill: "both" })
		if (anim) anim.onfinish = () => props.onClose()
		else props.onClose()
	}, [item.id, rect.x, rect.y, rect.w, rect.h])

	const go = useCallback(
		(d: number) => {
			if (closing.current || items.length < 2) return
			setFullLoaded(false)
			setVideoReady(false)
			setIndex((i) => (i + d + items.length) % items.length)
		},
		[items.length]
	)

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") close()
			else if (e.key === "ArrowRight") go(1)
			else if (e.key === "ArrowLeft") go(-1)
		}
		window.addEventListener("keydown", onKey)
		return () => window.removeEventListener("keydown", onKey)
	}, [close, go])

	const fill: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", display: "block" }
	const chromeText: React.CSSProperties = { position: "absolute", pointerEvents: "auto" }
	const edge = vp.w < 640 ? 10 : 16

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label={item.title || "Exploration item"}
			onClick={close}
			onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
			onTouchEnd={(e) => {
				const s = touch.current
				touch.current = null
				if (!s) return
				const dx = e.changedTouches[0].clientX - s.x
				const dy = e.changedTouches[0].clientY - s.y
				if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
					e.preventDefault()
					go(dx < 0 ? 1 : -1)
				}
			}}
			style={{ position: "fixed", inset: 0, zIndex: 2147483000, cursor: "zoom-out", ...fontStyle, ["--xpl-text" as any]: colors.text }}
		>
			<style>{CSS}</style>
			<div ref={overlayRef} style={{ position: "absolute", inset: 0, background: colors.overlay, opacity: 0 }} />
			<div key={item.id} ref={stageRef} style={{ position: "fixed", left: rect.x, top: rect.y, width: rect.w, height: rect.h, overflow: "hidden", background: item.color || "transparent", willChange: "transform, clip-path", transformOrigin: "50% 50%" }}>
				<img src={item.thumb} alt="" draggable={false} style={fill} />
				{item.type === "image" && item.src !== item.thumb && (
					<img src={item.src} alt={item.title || ""} draggable={false} decoding="async" onLoad={() => setFullLoaded(true)} style={{ ...fill, opacity: fullLoaded ? 1 : 0, transition: "opacity .35s ease" }} />
				)}
				{item.type === "video" && <video ref={videoRef} src={item.src} autoPlay muted loop playsInline onPlaying={() => setVideoReady(true)} style={{ ...fill, opacity: videoReady ? 1 : 0, transition: "opacity .35s ease" }} />}
			</div>
			<div ref={chromeRef} style={{ position: "fixed", inset: 0, pointerEvents: "none", opacity: 0 }}>
				{items.length > 1 && (
					<div style={{ ...chromeText, top: 12, left: edge, color: colors.muted, pointerEvents: "none", fontVariantNumeric: "tabular-nums" }}>
						{index + 1} / {items.length}
					</div>
				)}
				<button ref={closeRef} className="xpl-btn" onClick={(e) => (e.stopPropagation(), close())} style={{ ...chromeText, top: 12, right: edge, color: colors.text }}>
					{labels.close}
				</button>
				{opts.caption && (item.title || item.tags.length > 0) && (
					<div style={{ ...chromeText, left: edge, bottom: 14, right: 120, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", color: colors.caption, pointerEvents: "none" }}>
						{item.title && <span>{item.title}</span>}
						{item.tags.map((t) => (
							<span key={t} style={{ background: colors.pill, color: colors.pillText, fontSize: pillSize, lineHeight: 1, padding: "4px 7px", borderRadius: 3 }}>
								{t}
							</span>
						))}
					</div>
				)}
				{item.type === "video" && item.audio && (
					<button className="xpl-btn" onClick={(e) => (e.stopPropagation(), setMuted((m) => !m))} style={{ ...chromeText, right: edge, bottom: 14, color: colors.text }}>
						{muted ? labels.soundOn : labels.soundOff}
					</button>
				)}
			</div>
		</div>
	)
}

// ---------------------------------------------------------------- main component

type Props = {
	feedUrl: string
	defaultView: "grid" | "source"
	showFilters: boolean
	font?: React.CSSProperties
	layout?: Partial<typeof LAYOUT>
	colors?: Partial<typeof COLORS>
	lightbox?: Partial<typeof LIGHTBOX>
	labels?: Partial<typeof LABELS>
	style?: React.CSSProperties
}

/**
 * Exploration
 * @framerSupportedLayoutWidth any-prefer-fixed
 * @framerSupportedLayoutHeight auto
 * @framerIntrinsicWidth 1180
 * @framerIntrinsicHeight 900
 */
export default function Exploration(props: Props) {
	const { feedUrl = "", defaultView = "grid", showFilters = true, style } = props
	const L = { ...LAYOUT, ...(props.layout || {}) }
	const colors = { ...COLORS, ...(props.colors || {}) }
	const lb = { ...LIGHTBOX, ...(props.lightbox || {}) }
	const labels = { ...LABELS, ...(props.labels || {}) }
	const target = RenderTarget.current()
	const isStatic = target === RenderTarget.canvas || target === RenderTarget.thumbnail || target === RenderTarget.export

	const font = (props.font || {}) as React.CSSProperties
	const baseSize = parseFloat(String(font.fontSize ?? 13)) || 13
	const fontStyle: React.CSSProperties = {
		fontSize: 13,
		lineHeight: "1.4em",
		letterSpacing: "-0.01em",
		...font,
		fontFamily: font.fontFamily || FALLBACK_FONT,
		textAlign: "left",
		WebkitFontSmoothing: "antialiased",
	}
	const pillSize = Math.max(9, Math.round(baseSize * 0.82))

	const url = manifestUrl(feedUrl)
	const rootRef = useRef<HTMLDivElement>(null)
	const tiles = useRef(new Map<string, HTMLElement>())
	const [width, setWidth] = useState(1180)
	const [vh, setVh] = useState(900)
	const [feed, setFeed] = useState<Feed>(() => (url ? { status: "loading", items: [], tags: [] } : DEMO_FEED))
	const [tag, setTag] = useState<string | null>(null)
	const [view, setView] = useState<"grid" | "source">(defaultView)
	const [open, setOpen] = useState<number | null>(null)

	useEffect(() => setView(defaultView), [defaultView])

	// Measure own width (drives the responsive layout) and viewport height (caps source-ratio items)
	useIsoLayoutEffect(() => {
		const el = rootRef.current
		if (!el) return
		const measure = () => {
			const w = el.clientWidth
			if (w) setWidth((prev) => (Math.abs(prev - w) > 0.5 ? w : prev))
		}
		const onResize = () => setVh(window.innerHeight)
		measure()
		onResize()
		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null
		ro?.observe(el)
		window.addEventListener("resize", onResize)
		return () => {
			ro?.disconnect()
			window.removeEventListener("resize", onResize)
		}
	}, [])

	// Load the feed (cache-busted once a minute so new uploads show up quickly)
	useEffect(() => {
		if (!url) return setFeed(DEMO_FEED)
		let cancelled = false
		setFeed((f) => ({ ...f, status: "loading" }))
		const bust = Math.floor(Date.now() / 60000)
		fetch(url + (url.includes("?") ? "&" : "?") + "v=" + bust)
			.then((r) => {
				if (!r.ok) throw new Error("HTTP " + r.status)
				return r.json()
			})
			.then((m) => {
				if (cancelled) return
				const base = new URL(url, window.location.href)
				const abs = (p?: string) => (p ? new URL(p, base).toString() : undefined)
				const items: Item[] = (m.items || []).map((it: any) => ({ ...it, tags: it.tags || [], thumb: abs(it.thumb), src: abs(it.src), preview: abs(it.preview) }))
				const tags: string[] = m.tags || Array.from(new Set(items.flatMap((i) => i.tags))).sort()
				setFeed({ status: "ready", items, tags })
			})
			.catch((err) => !cancelled && setFeed({ status: "error", items: [], tags: [], error: String(err?.message || err) }))
		return () => {
			cancelled = true
		}
	}, [url])

	// ?tag=branding deep links
	useEffect(() => {
		if (isStatic) return
		try {
			const t = new URLSearchParams(window.location.search).get("tag")
			if (t) setTag(slug(t))
		} catch {}
	}, [])

	const selectTag = useCallback(
		(t: string | null) => {
			const s = t ? slug(t) : null
			setTag(s)
			if (isStatic) return
			try {
				const u = new URL(window.location.href)
				if (s) u.searchParams.set("tag", s)
				else u.searchParams.delete("tag")
				window.history.replaceState(window.history.state, "", u.toString())
			} catch {}
		},
		[isStatic]
	)

	const activeTag = tag && feed.tags.some((t) => slug(t) === tag) ? tag : null
	const items = useMemo(() => (activeTag ? feed.items.filter((i) => i.tags.some((t) => slug(t) === activeTag)) : feed.items), [feed.items, activeTag])

	// Responsive layout: 4 page columns → sidebar takes 1, work takes 3 (matches the site grid)
	const gap = L.gap
	const wide = showFilters ? width >= L.sidebarMinWidth : false
	const contentW = wide ? (3 * (width - 3 * gap)) / 4 + 2 * gap : width
	const phone = width < L.phoneWidth // phones: original ratio only, no view switch
	const activeView = phone ? "source" : view
	const cols = Math.max(1, Math.round(width >= L.sidebarMinWidth ? L.columns : L.columnsTablet))
	const tileW = (contentW - (cols - 1) * gap) / cols
	const aspect = L.tileAspect === "1" ? "1 / 1" : L.tileAspect.replace("/", " / ")

	const register = useCallback((id: string, el: HTMLElement | null) => {
		if (el) tiles.current.set(id, el)
		else tiles.current.delete(id)
	}, [])
	const openItem = (id: string) => {
		if (isStatic) return
		const i = items.findIndex((x) => x.id === id)
		if (i >= 0) setOpen(i)
	}
	const tileProps = (it: Item) => ({
		ref: (el: HTMLDivElement | null) => register(it.id, el),
		role: "button",
		tabIndex: 0,
		"aria-label": it.title ? "Open " + it.title : "Open",
		className: "xpl-tile",
		onClick: () => openItem(it.id),
		onKeyDown: (e: React.KeyboardEvent) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault()
				openItem(it.id)
			}
		},
	})

	// ---------- sidebar
	const sidebar = showFilters && (
		<div style={wide ? { position: "sticky", top: L.stickyTop, alignSelf: "start" } : { marginBottom: 28 }}>
			<div style={{ color: colors.muted }}>{labels.tags}</div>
			<div style={{ height: wide ? "1.4em" : 4 }} />
			<div style={wide ? { display: "flex", flexDirection: "column", alignItems: "flex-start" } : { display: "flex", flexWrap: "wrap", columnGap: 14, rowGap: 2 }}>
				{[null, ...feed.tags].map((t) => {
					const active = t ? activeTag === slug(t) : !activeTag
					return (
						<button key={t || "__all"} className="xpl-btn" aria-pressed={active} onClick={() => selectTag(t)} style={{ color: active ? colors.text : colors.muted }}>
							{t || labels.all}
						</button>
					)
				})}
			</div>
			{!phone && <div style={{ height: wide ? 44 : 18 }} />}
			{!phone && (
				<div style={{ display: "flex", alignItems: "center", gap: 40 }}>
					{(["grid", "source"] as const).map((v) => (
						<button key={v} className="xpl-btn" aria-pressed={view === v} onClick={() => setView(v)} style={{ display: "flex", alignItems: "center", gap: 16, color: view === v ? colors.text : colors.muted }}>
							<ViewIcon kind={v} color={view === v ? colors.text : colors.icon} />
							{v === "grid" ? labels.grid : labels.source}
						</button>
					))}
				</div>
			)}
		</div>
	)

	// ---------- content
	let content: React.ReactNode
	if (feed.status === "error") {
		content = <p style={{ margin: 0, color: colors.muted }}>Couldn’t load the feed ({feed.error}). Check the Feed URL.</p>
	} else if (feed.status === "loading") {
		content = (
			<div style={{ display: "grid", gridTemplateColumns: "repeat(" + (phone ? 1 : cols) + ", minmax(0, 1fr))", columnGap: gap, rowGap: L.rowGap }}>
				{Array.from({ length: phone ? 2 : cols * 2 }, (_, i) => (
					<div key={i} style={{ aspectRatio: aspect, background: colors.tile }} />
				))}
			</div>
		)
	} else if (!items.length) {
		content = <p style={{ margin: 0, color: colors.muted }}>{labels.empty}</p>
	} else if (activeView === "grid") {
		content = (
			<div key={"g-" + activeTag} className="xpl-fade" style={{ display: "grid", gridTemplateColumns: "repeat(" + cols + ", minmax(0, 1fr))", columnGap: gap, rowGap: L.rowGap }}>
				{items.map((it) => (
					<figure key={it.id} style={{ margin: 0, minWidth: 0 }}>
						<div {...tileProps(it)} style={{ position: "relative", width: "100%", aspectRatio: aspect, overflow: "hidden", background: it.color || colors.tile }}>
							<Media item={it} fit={L.tileFit} sizes={Math.ceil(tileW) + "px"} isStatic={isStatic} />
						</div>
						<Caption item={it} colors={colors} pillSize={pillSize} onTag={selectTag} />
					</figure>
				))}
			</div>
		)
	} else {
		const maxH = Math.max(240, vh - L.stickyTop - 70)
		content = (
			<div key={"s-" + activeTag} className="xpl-fade" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: L.sourceGap }}>
				{items.map((it) => {
					const d = it.density || 1
					const nw = it.width / d
					const nh = it.height / d
					const s = phone ? Math.min(1, contentW / nw) : Math.min(1, contentW / nw, maxH / nh) // phones: full width, keep ratio
					const w = Math.max(1, Math.floor(nw * s))
					return (
						<figure key={it.id} style={{ margin: 0, width: w, maxWidth: "100%" }}>
							<div {...tileProps(it)} style={{ position: "relative", width: "100%", aspectRatio: nw + " / " + nh, overflow: "hidden", background: it.color || colors.tile }}>
								<Media item={it} fit="cover" sizes={w + "px"} isStatic={isStatic} />
							</div>
							<Caption item={it} colors={colors} pillSize={pillSize} onTag={selectTag} />
						</figure>
					)
				})}
			</div>
		)
	}

	return (
		<div
			ref={rootRef}
			style={{
				...style,
				...fontStyle,
				position: "relative",
				width: "100%",
				boxSizing: "border-box",
				paddingTop: L.paddingTop,
				color: colors.text,
				display: wide ? "grid" : "block",
				gridTemplateColumns: wide ? "calc((100% - " + 3 * gap + "px) / 4) minmax(0, 1fr)" : undefined,
				columnGap: gap,
				alignItems: "start",
				minHeight: feed.status === "loading" ? "100vh" : undefined,
				["--xpl-text" as any]: colors.text,
			}}
		>
			<style>{CSS}</style>
			{sidebar}
			<div style={{ minWidth: 0 }}>
				{feed.status === "demo" && isStatic && <p style={{ margin: "0 0 14px", color: colors.muted }}>Demo content — paste your GitHub Pages address into “Feed URL”.</p>}
				{content}
			</div>
			{open !== null &&
				typeof document !== "undefined" &&
				items[open] &&
				createPortal(
					<Lightbox
						items={items}
						start={open}
						getTile={(id) => tiles.current.get(id)}
						onClose={() => setOpen(null)}
						colors={colors}
						fontStyle={fontStyle}
						labels={labels}
						opts={lb}
						tileFit={activeView === "grid" ? L.tileFit : "cover"}
						pillSize={pillSize}
					/>,
					document.body
				)}
		</div>
	)
}

// ---------------------------------------------------------------- property controls

addPropertyControls(Exploration, {
	feedUrl: {
		type: ControlType.String,
		title: "Feed URL",
		defaultValue: "",
		placeholder: "https://you.github.io/exploration/",
		description: "Your GitHub Pages address. Empty = demo content.",
	},
	defaultView: { type: ControlType.Enum, title: "Start view", options: ["grid", "source"], optionTitles: ["Grid", "Source"], defaultValue: "grid", displaySegmentedControl: true },
	showFilters: { type: ControlType.Boolean, title: "Sidebar", defaultValue: true },
	font: { type: ControlType.Font, title: "Font", controls: "extended", defaultFontType: "sans-serif", defaultValue: { fontSize: 13, lineHeight: "1.4em", letterSpacing: "-0.01em" } },
	layout: {
		type: ControlType.Object,
		title: "Layout",
		controls: {
			paddingTop: { type: ControlType.Number, title: "Top space", defaultValue: LAYOUT.paddingTop, min: 0, max: 400, step: 1, unit: "px" },
			stickyTop: { type: ControlType.Number, title: "Sticky top", defaultValue: LAYOUT.stickyTop, min: 0, max: 400, step: 1, unit: "px" },
			gap: { type: ControlType.Number, title: "Gap", defaultValue: LAYOUT.gap, min: 0, max: 100, step: 1, unit: "px" },
			rowGap: { type: ControlType.Number, title: "Row gap", defaultValue: LAYOUT.rowGap, min: 0, max: 200, step: 1, unit: "px" },
			columns: { type: ControlType.Number, title: "Columns", defaultValue: LAYOUT.columns, min: 1, max: 6, step: 1, displayStepper: true },
			columnsTablet: { type: ControlType.Number, title: "Tablet", defaultValue: LAYOUT.columnsTablet, min: 1, max: 4, step: 1, displayStepper: true },
			phoneWidth: { type: ControlType.Number, title: "Phone below", defaultValue: LAYOUT.phoneWidth, min: 0, max: 2000, step: 10, unit: "px", description: "Narrower than this: original ratio only, no view switch." },
			sidebarMinWidth: { type: ControlType.Number, title: "Sidebar from", defaultValue: LAYOUT.sidebarMinWidth, min: 400, max: 2000, step: 10, unit: "px" },
			tileAspect: { type: ControlType.Enum, title: "Tile ratio", options: ["1", "4/5", "3/4", "16/9"], optionTitles: ["1:1", "4:5", "3:4", "16:9"], defaultValue: LAYOUT.tileAspect },
			tileFit: { type: ControlType.Enum, title: "Tile fit", options: ["cover", "contain"], optionTitles: ["Fill", "Fit"], defaultValue: LAYOUT.tileFit, displaySegmentedControl: true },
			sourceGap: { type: ControlType.Number, title: "Source gap", defaultValue: LAYOUT.sourceGap, min: 0, max: 300, step: 1, unit: "px" },
		},
	},
	colors: {
		type: ControlType.Object,
		title: "Colors",
		controls: {
			text: { type: ControlType.Color, title: "Active", defaultValue: COLORS.text },
			muted: { type: ControlType.Color, title: "Muted", defaultValue: COLORS.muted },
			caption: { type: ControlType.Color, title: "Caption", defaultValue: COLORS.caption },
			pill: { type: ControlType.Color, title: "Tag fill", defaultValue: COLORS.pill },
			pillText: { type: ControlType.Color, title: "Tag text", defaultValue: COLORS.pillText },
			icon: { type: ControlType.Color, title: "Icon off", defaultValue: COLORS.icon },
			tile: { type: ControlType.Color, title: "Placeholder", defaultValue: COLORS.tile },
			overlay: { type: ControlType.Color, title: "Backdrop", defaultValue: COLORS.overlay },
		},
	},
	lightbox: {
		type: ControlType.Object,
		title: "Lightbox",
		controls: {
			padding: { type: ControlType.Number, title: "Padding", defaultValue: LIGHTBOX.padding, min: 0, max: 200, step: 1, unit: "px" },
			upscale: { type: ControlType.Boolean, title: "Upscale", defaultValue: LIGHTBOX.upscale, description: "Let small files grow to fill the screen." },
			caption: { type: ControlType.Boolean, title: "Caption", defaultValue: LIGHTBOX.caption },
		},
	},
	labels: {
		type: ControlType.Object,
		title: "Labels",
		controls: Object.fromEntries(Object.entries(LABELS).map(([k, v]) => [k, { type: ControlType.String, title: k.charAt(0).toUpperCase() + k.slice(1).replace(/([A-Z])/g, " $1"), defaultValue: v }])) as any,
	},
})
