# 十字绣找色器 · Cross-Stitch Colour Finder · Repère-couleurs point de croix

**中文** 打开一份十字绣图纸 PDF，点一种颜色（或图上任意一格），这种颜色的所有格子会高亮，其余变淡。可缩放、拖动，放大后显示图纸符号和每 10 格的刻度。

**English** Open a cross-stitch pattern PDF and pick a colour (or tap any square): every stitch of that colour is highlighted and the rest fades. Zoom and pan; symbols and 10-stitch rulers appear as you zoom in.

**Français** Ouvrez une grille de point de croix en PDF et choisissez une couleur (ou touchez une case) : tous les points de cette couleur sont mis en évidence et le reste s'estompe. Zoom et déplacement ; les symboles et les repères tous les 10 points apparaissent en zoomant.

The interface is available in 中文, English and Français (switch on the start screen or in the display settings).

## Privacy

The PDF is read entirely in the browser. Nothing is uploaded, there is no server and no AI. Patterns you open are remembered only in that browser's local storage, and you can delete them from the start screen.

## Which PDFs work

- PDFs exported directly from charting software, where every square of the chart is a symbol on a grid.
- Multi-page charts are joined automatically, including pages that overlap by a few rows or columns and pages that were saved sideways or upside down.
- If the colour key cannot be read, the chart still opens and stitches are told apart by symbol only.
- Scans, photos, and charts made only of coloured blocks without symbols cannot be read.

Checked so far with real pattern PDFs in two layouts (a multi-column "X / DMC" key table, and the "Symbol / Strands / Type / Number / Color" key list used by Heaven and Earth Designs patterns) and with a few synthetic layouts. Other layouts may need adjustments.

## Reporting a problem

If a PDF cannot be read or the result looks wrong, open an issue and include:

1. the text under "Technical details" in the error box, if there is one;
2. which software or shop the pattern came from;
3. a screenshot of the colour key page and of one chart page.

Please do not attach or commit the pattern PDF itself in public: most patterns are copyrighted.

## Hosting

This is a static site with no build step. To host it with GitHub Pages: push these files to a repository, then in **Settings → Pages** choose **Deploy from a branch**, branch `main`, folder `/ (root)`. The site appears at `https://<user>.github.io/<repository>/` a minute or two later.

## Files

| File | Purpose |
|---|---|
| `index.html` | The whole page: start screen, viewer, the three languages |
| `parser.js` | Reads the chart, the colour key and the page layout out of the PDF with fixed rules |
| `vendor/pdfjs/` | [pdf.js](https://mozilla.github.io/pdf.js/) 3.11.174 by Mozilla, Apache License 2.0 (see `vendor/pdfjs/LICENSE`) |
| `.nojekyll` | Tells GitHub Pages to serve the files as they are |
