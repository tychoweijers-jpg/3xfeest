# AgriRoute Noord-Holland (GitHub Pages)

Statische versie van de routeplanner. Geen server, Python of Docker nodig.

## Publiceren

1. Maak een lege GitHub-repository met de naam `agriroute`.
2. Zet in **Settings → Pages → Build and deployment → Source** op **Deploy from a branch**.
3. Kies branch `main` en map `/ (root)`.
4. Upload de bestanden van deze map, of push ze naar de repo.

## Bestanden

- `index.html` — pagina
- `styles.css` — vormgeving
- `app.js` — kaart, route via publieke Valhalla, waarschuwingen en eigen beperkingen
- `restrictions.json` — 547 beperkingen (541 echte OSM-objecten + 6 demo-objecten)
- `.nojekyll` — voorkomt dat GitHub Pages bestanden overslaat

Open daarna: `https://<gebruikersnaam>.github.io/agriroute/`

## Let op

Deze versie gebruikt een publieke testrouter en testdata. Controleer altijd bebording en lokale regels.
