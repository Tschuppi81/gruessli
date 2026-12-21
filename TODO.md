# Grüessli — TODO

## Go-live (gruessli.ch)

**Status (checked 2026-10-18):** `www.gruessli.ch` is **live and serving the app**
through the Cloudflare Tunnel (HTTP 200, `server: cloudflare`, real app HTML — so
traffic *is* routed edge → tunnel → `caddy:80`). This works without the full
(no-`skip_proxy`) deploy: Cloudflare terminates TLS at the edge and tunnels over
plain HTTP to Caddy, so no Let's Encrypt origin cert is needed for reachability.
Two gaps remain: the **apex has no DNS record** (bare `gruessli.ch` → browser
error), and the **live build is stale** (still shows the old `6 / 20 (examples)`
label removed in 9f8a55f).

- [x] Set the gruessli.ch zone **SSL/TLS mode = Full** (match tastenfuchs; not
      Flexible — avoids a redirect loop since Caddy terminates TLS). *(Confirmed
      2026-12-21 in the Cloudflare dashboard: mode = Full, matching tastenfuchs.)*
- [x] **Fix the apex** `gruessli.ch` — bare domain now serves the app (HTTP 200).
      *(Verified live 2026-12-04.)*
- [x] Decide **apex vs www**: apex is canonical and `www.gruessli.ch` 301-redirects
      to it (matches `<link rel=canonical href="https://gruessli.ch/">`).
      *(Verified live 2026-12-04: www → 301 → apex.)*
- [x] Add **gruessli.ch** as a zone in Cloudflare (same account as tastenfuchs).
- [x] At **Infomaniak**, point gruessli.ch's **nameservers** to the two
      Cloudflare nameservers (NS now `houston`/`coco`.ns.cloudflare.com).
- [x] In Cloudflare **Zero Trust → Tunnels → Public Hostnames**, add a public
      hostname → HTTP → `caddy:80` (done for `www.gruessli.ch`, proxied CNAME to
      Cloudflare anycast IPs; app responds 200).
  =>  This should all be done as it is online.., claude to check 

## Bugs
- [x] Changing one field resets other fields (*beim Ändern von Feldern werden
      andere Felder zurückgesetzt*). Root cause: duplicate `id="count"` (photo
      header span + rows/cols `<select>`) — `getElementById` returned the span,
      so the rows/cols control never wired up. Renamed the span to `photoCount`
      and the select/state to `lineCount`.

## SEO
Done in-repo (2026-12-04):
- [x] Real `/robots.txt` (text/plain, `Disallow: /api/`, links the sitemap) and
      `/sitemap.xml` (lists the canonical apex). Previously every path — robots
      and sitemap included — returned the app HTML with a 200.
- [x] Unknown paths now return a real **404** instead of a soft-200 copy of the
      app, so Google can't index an unbounded space of duplicate URLs.
- [x] JSON-LD structured data (`WebApplication` + `FAQPage`) in `index.html`.
      (Social meta — Open Graph / Twitter — intentionally left out.)
- [x] Explanatory **about + FAQ** content section below the editor (bilingual via
      the existing i18n dict) so the page has real text, not just UI.

Still open (not doable from the repo / bigger changes):
- [x] **Google Search Console**: add the gruessli.ch property, submit
      `https://gruessli.ch/sitemap.xml`, and use URL inspection to confirm the
      rendered HTML + indexing. This is the main reason it may be "not indexed"
      yet — a new site simply hasn't been crawled/registered.
- [x] **hreflang / separate language URLs**: now served as real `/de` and `/en`
      pages, each fully rendered in its language (title, meta, body, JSON-LD) with
      a self-canonical and the reciprocal `hreflang` cluster (x-default → `/de`).
      `/` 302-redirects by `Accept-Language`. The in-page toggle still switches
      without a reload but updates the URL via `history.pushState`. Strings live
      in `i18n.js`, shared by the browser and the server's SSR.
- [x] A couple of inbound links (the "Signale von aussen") help a brand-new
      domain get discovered and build trust.

## Nice-to-have
- [x] Desktop: keep the postcard visible while the controls menu scrolls. The
      header + postcard now share a sticky left column (pinned below the airmail
      stripe), so the title/preview stay in view while the control panel scrolls
      past them. Replaced an earlier JS header-measuring approach with a single
      sticky `.stage-col`.
- [ ] Mobile: move the controls menu into an overlay (e.g. a partial bottom
      sheet that leaves the postcard visible above it). Is this an improvement?
- [ ] Email link, or rating up/down.
- [x] Copy/SEO: "free online postcard creator?". Foregrounded *kostenlos* and
      added *online* in the title and description.
- [x] Caption text color and border. Added an "automatic colour" toggle that,
      when off, reveals a text-colour picker; a "Kontur" outline checkbox that
      strokes a contrasting edge around the caption glyphs; and a "Rahmen"
      box/frame around the caption with its own frame colour and an optional
      fill colour.
- [x] Movable caption text field over the image, and rotatable. A "Platzierung"
      selector offers three modes: "Oben (automatisch)" and "Unten (automatisch)"
      (default) auto-center the caption in a band above/below the grid, and "Frei
      über dem Bild" floats it over the photos (drag anywhere, rotate with a
      −45°..45° slider). Default background transparent; box/fill gives an
      opaque backing.
- [ ] Back up the `gruessli-data` volume (holds the postcard counter) — it is a
      named Docker volume, not Postgres, so it is outside the DB-backup flow.
- [ ] Consider abuse protection beyond rate limiting if the counter matters
      (the increment endpoint is intentionally public).
- [x] More postcard caption fonts — replaced the three system styles with six
      postcard-friendly Google Fonts (Caveat, Patrick Hand, Amatic SC, Fredoka,
      Playfair Display, Pacifico), force-loaded before preview/export draw.

## Done
- [x] Favicon — inline SVG postcard-with-photo-grid icon in `index.html`
      (data-URI, no extra file).
- [x] Background color picker — custom-colour input restyled as a rainbow
      circle, added a light-blue swatch, and reordered swatches bright → dark.
- [x] Tooltips on the per-thumbnail controls — the ‹ / × / › buttons now carry
      a localized hover `title` (reusing their aria-label).
