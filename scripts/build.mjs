#!/usr/bin/env node
/**
 * Exploration feed builder
 * ------------------------
 * Reads everything in /media, makes web-friendly versions (thumbnails, compressed
 * videos, GIF → MP4) and writes _site/manifest.json for the Framer component.
 *
 * File naming (all parts optional):
 *   [YYYY-MM-DD ]Title[ #tag #another-tag][@2x].ext
 *   e.g. "2025-03-14 Packaging exploration #branding #packaging.jpg"
 * Sub-folders of /media also become tags:  media/Motion/Loop study.mp4  →  tag "Motion"
 * Files or folders starting with "_" or "." are ignored (use media/_drafts/ for WIP).
 */
import { promises as fs, createReadStream } from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import sharp from "sharp"

const exec = promisify(execFile)
const ROOT = process.cwd()
const MEDIA = path.join(ROOT, "media")
const OUT = path.join(ROOT, "_site")
const CACHE = path.join(ROOT, ".cache", "media")

// Bump CACHE_VERSION when changing any setting below to force a full rebuild.
const CACHE_VERSION = 2
const CONFIG = {
	thumbWidth: 1200, // grid tiles (covers 3 columns on retina screens)
	fullMaxEdge: 2560, // images in lightbox + source-ratio view
	keepOriginalUnderBytes: 2_500_000, // small web-ready images are served untouched
	videoMaxEdge: 1920, // lightbox video
	previewMaxEdge: 960, // muted grid preview
	previewMaxSeconds: 30,
	concurrency: 2,
}

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif", ".tif", ".tiff"])
const WEB_IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"])
const GIF_EXT = new Set([".gif"])
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm"])
const SVG_EXT = new Set([".svg"])

// ---------------------------------------------------------------- helpers

const log = (...a) => console.log(...a)
const posix = (p) => p.split(path.sep).join("/")

async function exists(p) {
	try {
		await fs.access(p)
		return true
	} catch {
		return false
	}
}

async function walk(dir, base = dir) {
	const out = []
	let entries = []
	try {
		entries = await fs.readdir(dir, { withFileTypes: true })
	} catch {
		return out
	}
	for (const e of entries) {
		if (e.name.startsWith(".") || e.name.startsWith("_")) continue
		const abs = path.join(dir, e.name)
		if (e.isDirectory()) out.push(...(await walk(abs, base)))
		else if (e.isFile()) out.push({ abs, rel: posix(path.relative(base, abs)) })
	}
	return out
}

function hashFile(file) {
	return new Promise((resolve, reject) => {
		const h = crypto.createHash("sha1")
		createReadStream(file)
			.on("data", (d) => h.update(d))
			.on("end", () => resolve(h.digest("hex").slice(0, 16)))
			.on("error", reject)
	})
}

function prettyTag(raw) {
	const t = raw.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim()
	const explicit = t !== t.toLowerCase()
	return { key: t.toLowerCase(), label: explicit ? t : t.replace(/(^|\s)(\p{L})/gu, (m, s, c) => s + c.toUpperCase()), explicit }
}

/** "2025-03-14 Packaging exploration #branding #packaging@2x" → parts */
function parseName(rel) {
	const parts = rel.split("/")
	const file = parts.pop()
	let base = file.slice(0, file.length - path.extname(file).length)

	let density = 1
	base = base.replace(/@([23])x\b/i, (_, d) => {
		density = Number(d)
		return ""
	})

	let date = null
	let badDate = null
	base = base.replace(/^(\d{4}-\d{2}-\d{2})(?:[\s_.-]+|$)/, (_, d) => {
		const [y, m, day] = d.split("-").map(Number)
		const t = new Date(Date.UTC(y, m - 1, day))
		if (m >= 1 && m <= 12 && t.getUTCDate() === day) date = d
		else badDate = d // e.g. 2026-22-03 — ignored for ordering, still removed from the title
		return ""
	})

	const rawTags = [...parts]
	base = base.replace(/(^|\s)#([^\s#]+)/gu, (_, s, t) => {
		rawTags.push(t)
		return " "
	})

	let title = base.replace(/\s+/g, " ").trim()
	if (!title.includes(" ") && title.includes("_")) title = title.replace(/_+/g, " ").trim()

	return { title, rawTags, date, badDate, density }
}

function avgColor({ data, info }) {
	const ch = info.channels
	let r = 0
	let g = 0
	let b = 0
	const n = data.length / ch
	for (let i = 0; i < data.length; i += ch) {
		r += data[i]
		g += data[i + 1]
		b += data[i + 2]
	}
	const hex = (v) =>
		Math.round(v / n)
			.toString(16)
			.padStart(2, "0")
	return `#${hex(r)}${hex(g)}${hex(b)}`
}

async function colorOf(input, hasAlpha) {
	if (hasAlpha) return null
	const raw = await sharp(input, { failOn: "none" }).rotate().resize(16, 16, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
	return avgColor(raw)
}

async function gitAddedDate(rel) {
	try {
		const { stdout } = await exec("git", ["log", "--follow", "--diff-filter=A", "--format=%aI", "--", `media/${rel}`], { cwd: ROOT })
		const lines = stdout.trim().split("\n").filter(Boolean)
		return lines.length ? lines[lines.length - 1] : null
	} catch {
		return null
	}
}

async function ffprobe(file) {
	const { stdout } = await exec("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file], { maxBuffer: 20e6 })
	return JSON.parse(stdout)
}

async function ffmpeg(args) {
	await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 50e6 })
}

const boxScale = (max) => `scale='min(${max},iw)':'min(${max},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`

// ---------------------------------------------------------------- processors
// Each processor writes files into `dir` and returns item fields (paths relative to dir).

async function processImage(src, dir, ext, bytes) {
	const meta = await sharp(src, { failOn: "none" }).metadata()
	let { width, height } = meta
	if ((meta.orientation || 1) >= 5) [width, height] = [height, width]
	// PNGs often carry an alpha channel that is fully opaque — only treat real transparency as such
	const hasAlpha = !!meta.hasAlpha && !(await sharp(src, { failOn: "none" }).stats()).isOpaque

	const thumbWidth = Math.min(width, CONFIG.thumbWidth)
	await sharp(src, { failOn: "none" }).rotate().resize({ width: thumbWidth, withoutEnlargement: true }).webp({ quality: 80, alphaQuality: 90 }).toFile(path.join(dir, "thumb.webp"))

	let full
	let fullWidth = width
	const longEdge = Math.max(width, height)
	if (WEB_IMAGE_EXT.has(ext) && longEdge <= CONFIG.fullMaxEdge && bytes <= CONFIG.keepOriginalUnderBytes && (meta.orientation || 1) === 1) {
		full = `full${ext === ".jpeg" ? ".jpg" : ext}`
		await fs.copyFile(src, path.join(dir, full))
	} else {
		full = "full.webp"
		const info = await sharp(src, { failOn: "none" })
			.rotate()
			.resize({ width: CONFIG.fullMaxEdge, height: CONFIG.fullMaxEdge, fit: "inside", withoutEnlargement: true })
			.webp({ quality: 88, alphaQuality: 95 })
			.toFile(path.join(dir, full))
		fullWidth = info.width
	}

	return { type: "image", width, height, color: await colorOf(src, hasAlpha), thumb: "thumb.webp", thumbWidth, src: full, srcWidth: fullWidth }
}

async function processSvg(src, dir) {
	const meta = await sharp(src).metadata()
	await fs.copyFile(src, path.join(dir, "full.svg"))
	return { type: "image", width: meta.width || 1000, height: meta.height || 1000, color: null, thumb: "full.svg", thumbWidth: meta.width || 1000, src: "full.svg", srcWidth: meta.width || 1000 }
}

async function processGif(src, dir, bytes) {
	const meta = await sharp(src, { animated: true, failOn: "none" }).metadata()
	if ((meta.pages || 1) <= 1) return processImage(src, dir, ".gif", bytes)
	const width = meta.width
	const height = meta.pageHeight || meta.height

	const thumbWidth = Math.min(width, CONFIG.thumbWidth)
	await sharp(src, { failOn: "none" }).resize({ width: thumbWidth, withoutEnlargement: true }).webp({ quality: 85 }).toFile(path.join(dir, "thumb.webp"))

	await ffmpeg(["-i", src, "-vf", `${boxScale(CONFIG.videoMaxEdge)},format=yuv420p`, "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-movflags", "+faststart", "-an", path.join(dir, "full.mp4")])

	return {
		type: "video",
		loop: true,
		audio: false,
		gif: true,
		width,
		height,
		color: await colorOf(path.join(dir, "thumb.webp"), false),
		thumb: "thumb.webp",
		thumbWidth,
		src: "full.mp4",
		preview: "full.mp4",
		duration: null,
	}
}

async function processVideo(src, dir, ext) {
	const probe = await ffprobe(src)
	const v = probe.streams.find((s) => s.codec_type === "video")
	if (!v) throw new Error("no video stream")
	const a = probe.streams.find((s) => s.codec_type === "audio")

	let width = v.width
	let height = v.height
	const sar = v.sample_aspect_ratio
	if (sar && sar !== "1:1" && sar !== "0:1") {
		const [n, d] = sar.split(":").map(Number)
		if (n && d) width = Math.round((width * n) / d)
	}
	const rot = Number(v.side_data_list?.find((d) => d.rotation != null)?.rotation ?? v.tags?.rotate ?? 0)
	if (Math.abs(rot) % 180 === 90) [width, height] = [height, width]
	const duration = Number(probe.format?.duration || v.duration || 0) || null
	const longEdge = Math.max(width, height)

	// Full-quality version for the lightbox
	const canCopy = (ext === ".mp4" || ext === ".m4v") && v.codec_name === "h264" && v.pix_fmt === "yuv420p" && longEdge <= CONFIG.videoMaxEdge && (!a || a.codec_name === "aac")
	if (canCopy) {
		await ffmpeg(["-i", src, "-map", "0:v:0", ...(a ? ["-map", "0:a:0"] : []), "-c", "copy", "-movflags", "+faststart", path.join(dir, "full.mp4")])
	} else {
		await ffmpeg(["-i", src, "-map", "0:v:0", ...(a ? ["-map", "0:a:0", "-c:a", "aac", "-b:a", "160k"] : ["-an"]), "-vf", `${boxScale(CONFIG.videoMaxEdge)},format=yuv420p`, "-c:v", "libx264", "-crf", "21", "-preset", "medium", "-movflags", "+faststart", path.join(dir, "full.mp4")])
	}

	// Light, silent preview for the grid
	let preview = "full.mp4"
	if (longEdge > CONFIG.previewMaxEdge * 1.2 || a || (duration && duration > CONFIG.previewMaxSeconds)) {
		preview = "preview.mp4"
		await ffmpeg(["-i", src, "-t", String(CONFIG.previewMaxSeconds), "-map", "0:v:0", "-an", "-vf", `${boxScale(CONFIG.previewMaxEdge)},format=yuv420p`, "-c:v", "libx264", "-crf", "27", "-preset", "medium", "-movflags", "+faststart", path.join(dir, preview)])
	}

	// Poster frame (10% in, max 1s — skips black first frames)
	const at = duration && duration > 1 ? Math.min(1, duration * 0.1) : 0
	const posterJpg = path.join(dir, "_poster.jpg")
	await ffmpeg(["-ss", String(at), "-i", src, "-frames:v", "1", "-q:v", "2", posterJpg])
	const thumbWidth = Math.min(width, CONFIG.thumbWidth)
	await sharp(posterJpg).resize({ width: thumbWidth, withoutEnlargement: true }).webp({ quality: 82 }).toFile(path.join(dir, "thumb.webp"))
	const color = await colorOf(posterJpg, false)
	await fs.rm(posterJpg, { force: true })

	return { type: "video", loop: true, audio: !!a, width, height, color, thumb: "thumb.webp", thumbWidth, src: "full.mp4", preview, duration }
}

// ---------------------------------------------------------------- main

async function processFile(file) {
	const ext = path.extname(file.rel).toLowerCase()
	const kind = IMAGE_EXT.has(ext) ? "image" : GIF_EXT.has(ext) ? "gif" : VIDEO_EXT.has(ext) ? "video" : SVG_EXT.has(ext) ? "svg" : null
	if (!kind) return { skipped: `unsupported file type ${ext}` }

	const stat = await fs.stat(file.abs)
	const hash = await hashFile(file.abs)
	const key = `v${CACHE_VERSION}-${hash}`
	const dir = path.join(CACHE, key)
	const metaFile = path.join(dir, "meta.json")

	let fields
	if (await exists(metaFile)) {
		fields = JSON.parse(await fs.readFile(metaFile, "utf8"))
		log(`  cached   ${file.rel}`)
	} else {
		await fs.rm(dir, { recursive: true, force: true })
		await fs.mkdir(dir, { recursive: true })
		const t = Date.now()
		if (kind === "image") fields = await processImage(file.abs, dir, ext, stat.size)
		else if (kind === "gif") fields = await processGif(file.abs, dir, stat.size)
		else if (kind === "video") fields = await processVideo(file.abs, dir, ext)
		else fields = await processSvg(file.abs, dir)
		await fs.writeFile(metaFile, JSON.stringify(fields))
		log(`  built    ${file.rel}  (${((Date.now() - t) / 1000).toFixed(1)}s)`)
	}

	// Publish derivatives under a content hash → URLs never go stale
	const outDir = path.join(OUT, "m", hash)
	await fs.mkdir(outDir, { recursive: true })
	for (const f of await fs.readdir(dir)) {
		if (f === "meta.json") continue
		await fs.copyFile(path.join(dir, f), path.join(outDir, f))
	}

	const name = parseName(file.rel)
	if (name.badDate) log(`  warning  ${file.rel}: "${name.badDate}" is not a valid date (YYYY-MM-DD) — using the upload date instead`)
	const date = name.date || (await gitAddedDate(file.rel)) || stat.mtime.toISOString()
	const url = (f) => (f ? `m/${hash}/${f}` : undefined)

	return {
		key,
		item: {
			id: crypto.createHash("sha1").update(file.rel).digest("hex").slice(0, 10),
			file: file.rel,
			title: name.title,
			rawTags: name.rawTags,
			date: date.slice(0, 10),
			sortDate: new Date(name.date ? `${name.date}T12:00:00Z` : date).toISOString(),
			density: name.density,
			...fields,
			thumb: url(fields.thumb),
			src: url(fields.src),
			preview: url(fields.preview),
		},
	}
}

async function pool(list, n, fn) {
	const results = new Array(list.length)
	let i = 0
	await Promise.all(
		Array.from({ length: Math.min(n, list.length) }, async () => {
			while (i < list.length) {
				const idx = i++
				results[idx] = await fn(list[idx])
			}
		})
	)
	return results
}

async function main() {
	const started = Date.now()
	await fs.rm(OUT, { recursive: true, force: true })
	await fs.mkdir(path.join(OUT, "m"), { recursive: true })
	await fs.mkdir(CACHE, { recursive: true })

	const files = await walk(MEDIA)
	log(`Found ${files.length} file(s) in media/`)

	const errors = []
	const results = await pool(files, CONFIG.concurrency, async (f) => {
		try {
			const r = await processFile(f)
			if (r.skipped) log(`  skipped  ${f.rel}  (${r.skipped})`)
			return r
		} catch (err) {
			errors.push({ file: f.rel, error: String(err.message || err).slice(0, 400) })
			log(`  FAILED   ${f.rel}: ${err.message || err}`)
			return {}
		}
	})

	// Tags: merge case-insensitively; explicit casing (CGI, 3D) wins over auto title-case
	const tagMap = new Map()
	const items = []
	for (const r of results) {
		if (!r.item) continue
		const tags = []
		for (const raw of r.item.rawTags) {
			const t = prettyTag(raw)
			if (!t.key) continue
			const prev = tagMap.get(t.key)
			if (!prev || (!prev.explicit && t.explicit)) tagMap.set(t.key, t)
			if (!tags.includes(t.key)) tags.push(t.key)
		}
		const { rawTags, ...rest } = r.item
		items.push({ ...rest, tags })
	}
	for (const it of items) it.tags = it.tags.map((k) => tagMap.get(k).label)
	items.sort((a, b) => b.sortDate.localeCompare(a.sortDate) || a.title.localeCompare(b.title) || a.file.localeCompare(b.file))
	for (const it of items) delete it.sortDate

	const tags = [...tagMap.values()].map((t) => t.label).sort((a, b) => a.localeCompare(b))
	const manifest = { version: 1, generatedAt: new Date().toISOString(), count: items.length, tags, items }
	await fs.writeFile(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 1))
	await fs.writeFile(path.join(OUT, "build-report.json"), JSON.stringify({ generatedAt: manifest.generatedAt, files: files.length, items: items.length, errors }, null, 2))
	await fs.copyFile(path.join(ROOT, "scripts", "preview.html"), path.join(OUT, "index.html"))

	// Drop cache entries for files that no longer exist (keeps the Actions cache small)
	const used = new Set(results.filter((r) => r && r.key).map((r) => r.key))
	for (const d of await fs.readdir(CACHE)) if (!used.has(d)) await fs.rm(path.join(CACHE, d), { recursive: true, force: true })

	log(`\n✓ ${items.length} item(s), ${tags.length} tag(s), ${errors.length} error(s) in ${((Date.now() - started) / 1000).toFixed(1)}s`)
	if (errors.length) log("Some files failed — see _site/build-report.json. The rest were published.")
}

main().catch((err) => {
	console.error(err)
	process.exit(1)
})
