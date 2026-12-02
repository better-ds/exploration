# Exploration feed

Drop images, GIFs and videos into `media/`. GitHub optimises them and publishes a feed, and the **Exploration** page on bepluspluser.com picks it up by itself, about 1–2 minutes after you upload. You don't need to republish in Framer.

```
media/  ──push──▶  GitHub Action (thumbnails, GIF→MP4, video compression, manifest.json)  ──▶  GitHub Pages  ──▶  Framer component
```

---

## One-time setup (≈ 5 min)

1. **Create a public repo** on GitHub, for example `exploration`. (GitHub Pages on a private repo needs a paid plan.)
2. **Repo → Settings → Pages → Build and deployment → Source: `GitHub Actions`.**
3. **Push this folder** (the `.github` folder is hidden in Finder, so push with git rather than drag-and-drop):
   ```bash
   cd exploration
   git init -b main
   git add .
   git commit -m "Exploration feed"
   git remote add origin https://github.com/YOUR-USERNAME/exploration.git
   git push -u origin main
   ```
4. **Actions tab → "Publish exploration feed"** should turn green. Then open
   `https://YOUR-USERNAME.github.io/exploration/`, a plain check page that lists everything in the feed.
   *(If the first run failed because Pages wasn't switched on yet, do step 2 and click "Re-run all jobs".)*
5. **Framer → /exploration → select "Exploration Feed" → Feed URL** → paste
   `https://YOUR-USERNAME.github.io/exploration/` → **Publish**.

---

## Adding work

**On github.com** (desktop or phone): open `media/` → **Add file → Upload files** → drag files in → **Commit changes**.
To remove or rename something, delete or rename the file there. The site updates in the same way.

**Name the file to set its title and tags:**

| File name | Shows as |
|---|---|
| `Symbol for Hypermedica #branding.png` | “Symbol for Hypermedica”, tag **Branding** |
| `Packaging exploration #branding #packaging.jpg` | two tags |
| `Symbol for 2ex #CGI #art-direction.mp4` | tags **CGI** and **Art Direction**. Lowercase is auto-capitalised, your own capitals are kept, and `-` becomes a space |
| `Motion/Loop study.gif` | a folder name inside `media/` also becomes a tag (**Motion**) |
| `2024-05-01 Old identity #branding.jpg` | a date at the start sets the position in the feed |
| `Poster #print@2x.png` | `@2x` makes **Source ratio** view show it at half its pixel size, for retina exports |
| `_drafts/anything.png` | anything starting with `_` is ignored, so keep work in progress there |

**Order:** newest first, by the date the file was first committed (or the date in the name).

---

## What happens to your files

| You upload | Grid | Lightbox / Source ratio |
|---|---|---|
| JPG · PNG · WebP · AVIF · TIFF | 1200 px WebP thumbnail | original if small, otherwise 2560 px WebP |
| SVG | as is | as is |
| GIF | converted to MP4 (usually 5–10× smaller), loops silently | same MP4 |
| MP4 · MOV · M4V · WebM | 960 px silent preview, plays only while on screen | H.264 up to 1920 px; audio kept, with a "Sound on" toggle |

Processed files are cached between runs, so only new uploads cost build time.

**Limits:** the GitHub web uploader takes files up to **25 MB** (git push allows 100 MB). Keep the whole repo under about **1 GB**, GitHub Pages' size limit. Export videos at web bitrates before uploading.

---

## Framer component settings

Select **Exploration Feed** on the /exploration page:

- **Feed URL**: your Pages address. Leave it empty to see demo content.
- **Start view**: Grid or Source ratio.
- **Sidebar**: tag filter and view switch.
- **Font**: set to Söhne Buch 13 px.
- **Layout**: top space, sticky offset, gaps, columns for desktop/tablet, tile ratio (1:1 · 4:5 · 3:4 · 16:9), tile fit. **Phone below** (790 px): phones always show original ratio, with no view switch.
- **Colors / Lightbox / Labels**: all text and colours are editable.

Extras: tag links (`/exploration?tag=branding`), ← → keys and swipe inside the lightbox, Esc or click to close. Videos only play while visible.

The component source is also in `framer/Exploration.tsx`, in case you ever need to re-add it.
