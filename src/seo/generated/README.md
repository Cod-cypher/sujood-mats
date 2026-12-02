One JSON file per page written by the daily generator (`scripts/seo-daily/`).

- File name is `<slug>.json`; the page is served at `/<slug>/`.
- The shape is `GeneratedPageContent` in `../generatedPage.ts`. Text is plain, with
  `[text](/path/)` for internal links and `**text**` for bold.
- `index.ts` in this folder is built by `npm run seo:index` and is not committed.
- `inboundLinks` are sentences this page adds to older pages so they link to it. They
  are inserted into the older page when the site is built; no other file changes.
- To remove a page, delete its JSON file (its inbound links go with it). To edit one, edit the JSON and bump `updated`.
