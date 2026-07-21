# RDA/RDS Viewer

View R serialized data files (`.rds`, `.rda`, `.RData`) directly inside VS Code — no R installation required.

The extension implements a pure TypeScript parser for R's binary serialization format (as documented in `src/main/serialize.c` / the "R Internals" manual), so it can display data even on machines that don't have R installed.

## Features

- Opens `.rds`, `.rda`, `.RData` files in a read-only custom editor.
- Renders `data.frame`s as sortable, paginated tables with per-column search/filter boxes (similar to Data Wrangler).
- Renders factors (with resolved level labels), matrices (with row/column names), and named vectors as tables.
- Falls back to a collapsible tree view for lists, nested structures, S4 objects, and other R types.
- Supports multiple objects per `.rda`/`.RData` file (as written by `save(x, y, z, file = ...)`) via an object picker.
- Handles gzip, bzip2, xz, and uncompressed serialization streams.
- Decodes the most common ALTREP-compacted vectors (e.g. `1:n` integer/real sequences), which appear in almost every serialized `data.frame`.

## Known limitations

- Only the binary "XDR" serialization stream is supported (the default for `save()`/`saveRDS()`); the ASCII and native-binary formats are not.
- Byte-compiled closures (`BCODESXP`) and some rarer ALTREP classes are not decoded; the affected object will show a clear error instead of a crash.
- This is a read-only viewer — it does not edit or re-save R data files.

## Installation

```bash
npm run package        # create .vsix-file locally
code --install-extension rda-viewer-0.0.1.vsix   # install
```

## Usage

Just open a `.rds`, `.rda`, or `.RData` file in VS Code. If the file contains multiple objects, use the dropdown at the top of the editor to switch between them.

## Requirements

None — R does not need to be installed.

## Release Notes

### 0.0.1

Initial release: data.frame/matrix/factor/vector table rendering, multi-object RDA support, gzip/bzip2/xz decompression, per-column filtering.
