# PDF -> Webpage Blog (v1.1)

Oru static blog: PDF report-a upload panna, adhu **webpage-a maari** post aagum. Server illa, database illa — ellam browser-la nadakkum, site GitHub Pages-la free-a host aagum.

```
index.html          -> report list (search, tag filter)
post.html?s=slug    -> single post (dynamic view; local drafts-kku)
p/<slug>/index.html -> published post-in static page (SEO, og:title, JS illa)
admin.html          -> PDF upload, convert, edit, preview, publish
assets/js/converter.js -> PDF -> blocks (heading, paragraph, list, table, image)
assets/js/admin.js     -> editor + GitHub publish
posts/index.json       -> post list (publish aagum bodhu automatic-a update aagum)
posts/<slug>.json      -> oru post
posts/assets/<slug>.pdf-> original PDF
sitemap.xml / feed.xml -> siteUrl set panna publish-la automatic-a generate aagum
```

## Setup (oru thadava)

1. **Repo create** pannunga (public), indha folder-a upload pannunga (root-la `index.html` irukkanum).
2. Repo **Settings -> Pages**: Source = *Deploy from a branch*, Branch = `main`, Folder = `/ (root)`. Save.
3. Site open pannunga: `https://<username>.github.io/<repo>/`
4. **Admin** -> password set pannunga (ee browser-la mattum save aagum).
5. **Settings** tab: owner, repo name, branch (`main`), posts folder (`posts`), site URL (optional).
6. **Token**: GitHub -> Settings -> Developer settings -> Personal access tokens -> **Fine-grained token**.
   - Repository access: ee repo mattum
   - Permissions -> **Contents: Read and write**
   - Token-a Settings-la paste panni **Save**, appuram **Test connection**.

## Oru post poduradhu

1. Admin -> New post -> PDF-a izhuthu vidunga (max 45 MB).
2. **Convert to webpage** — progress bar; mudinjadhum stats (page, heading, table, image, scanned) kaattum.
3. Title / slug / date / tags / summary sari paakkavum. Content block ellam edit pannalaam:
   text, table cell, row/column add-remove, image replace, block move/delete.
4. **Preview** — publish panna munnadi webpage epdi theriyum nu paakkalaam.
5. **Publish to GitHub** — idhu ellaam commit aagum:
   `posts/<slug>.json`, `posts/assets/<slug>.pdf`, `p/<slug>/index.html`, `posts/index.json`
   (+ `sitemap.xml`, `feed.xml` siteUrl set panna). 1-2 minute-la site update aagum.

Token illama try panna **Save local draft** (illa Ctrl+S) — antha post ungal browser-la mattum.

## Enna automatic-a convert aagum

| PDF-la | Webpage-la |
|---|---|
| Periya/bold title line | H1 / H2 / H3 |
| Paragraph (page break-a thandi irundhaalum) | `<p>` |
| `•` / `1.` list | `<ul>` |
| Column-a irukkura rows (wrap aana cell-um) | `<table>` (header row `th`) |
| Embedded image (document order-la) | `<figure><img>` (max 1000px, JPEG) |
| Two-column page | Left column full-a, appuram right column |
| Scanned page (text illa) | Page image + note |
| Page number / header / footer | remove aagum |

## Limitations (nermaiyaa)

- **Scanned PDF**: page image-a varum, text-a illa (OCR illa). Text venumna OCR thevai — adhu vera tool.
- Vector-a irukkura chart (lines/shapes) image-a varadhu — andha page-ku *snapshot* option use pannunga.
- Complex magazine layout (floating text box, footnote, side notes) order sariya varadhu — edit pannanum.
- Table detection x-position heuristic; merged cell / nested table varadhu. Editor-la cell edit pannalaam.
- 45 MB mela PDF GitHub API limit-a thaandum.
- Password gate = browser-la mattum (static site-la server illa). Asal-aana security = GitHub token, adhu ungal browser-la mattum (`localStorage`). Vera device-la irundhu post panna anga token thirumba podunga. Token-a repo-la commit pannaadhinga.
- Edit panradhu local-a autosave aagum (same browser). Vera device-la andha draft varadhu.

## Local-a test panna

```bash
python3 -m http.server 8000
# http://localhost:8000/admin.html
```

`file://`-la direct-a open panna pdf.js worker block aagum — local server use pannunga.

Build: v1.1.0 · 2026-12-20
