// Webview client script: renders the view models posted by the extension
// host (data.frame/matrix tables, generic vectors, or a tree fallback).

(function () {
  const vscode = acquireVsCodeApi();
  const content = document.getElementById('content');
  const select = document.getElementById('objectSelect');
  const selectLabel = document.getElementById('objectSelectLabel');
  const formatInfo = document.getElementById('formatInfo');

  const ROWS_PER_PAGE = 200;
  let currentModel = null;

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'error':
        content.innerHTML = '';
        content.appendChild(renderError(msg.message));
        break;
      case 'init':
        formatInfo.textContent = `Serialization format v${msg.formatVersion}`;
        if (msg.objectNames.length > 1) {
          select.style.display = '';
          selectLabel.style.display = '';
          select.innerHTML = '';
          msg.objectNames.forEach((name, i) => {
            const opt = document.createElement('option');
            opt.value = String(i);
            opt.textContent = name;
            select.appendChild(opt);
          });
          select.onchange = () => {
            vscode.postMessage({ type: 'selectObject', index: Number(select.value) });
          };
        } else if (msg.objectNames.length === 0) {
          content.textContent = 'No objects found in this file.';
        }
        break;
      case 'object':
        currentModel = msg.model;
        render();
        break;
      case 'objectError':
        content.innerHTML = '';
        content.appendChild(renderError(msg.message));
        break;
    }
  });

  function renderError(message) {
    const div = document.createElement('div');
    div.className = 'error-box';
    div.textContent = message;
    return div;
  }

  function render() {
    content.innerHTML = '';
    if (!currentModel) return;
    content.appendChild(renderModel(currentModel));
  }

  /** Renders any ViewModel (used both for the top-level object and for
   *  expanded nested cells, e.g. a list-column holding a nested tibble). */
  function renderModel(model) {
    switch (model.type) {
      case 'dataframe':
        return renderDataFrame(model);
      case 'matrix':
        return renderMatrix(model);
      case 'vector':
        return renderVector(model);
      case 'tree':
        return renderTree(model);
      case 'scalar':
        return renderScalar(model);
      default: {
        const div = document.createElement('div');
        div.textContent = 'Unsupported view.';
        return div;
      }
    }
  }

  function cellText(v) {
    if (v && typeof v === 'object' && v.kind === 'nested') return v.preview;
    if (v === null || v === undefined) return 'NA';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (typeof v === 'number' && Number.isNaN(v)) return 'NaN';
    return String(v);
  }

  function isNestedCell(v) {
    return !!v && typeof v === 'object' && v.kind === 'nested';
  }

  /** Builds a <td> for a data.frame/matrix cell. Nested cells (list-columns,
   *  e.g. a column of nested tibbles) render as a toggle button that expands
   *  an inline detail row showing the full nested table/tree/value. */
  function makeCellElement(value, colSpanTotal) {
    const td = document.createElement('td');
    if (!isNestedCell(value)) {
      td.textContent = cellText(value);
      return td;
    }
    td.className = 'nested-cell';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nested-toggle';
    btn.textContent = '\u25b8 ' + value.preview;
    let detailRow = null;
    btn.onclick = () => {
      const tr = td.closest('tr');
      if (detailRow) {
        detailRow.remove();
        detailRow = null;
        btn.textContent = '\u25b8 ' + value.preview;
        btn.setAttribute('aria-expanded', 'false');
        return;
      }
      detailRow = document.createElement('tr');
      detailRow.className = 'nested-detail-row';
      const detailTd = document.createElement('td');
      detailTd.colSpan = colSpanTotal;
      // Wrap in a sticky container so the expanded view appears within the
      // currently visible (horizontally scrolled) viewport of the table,
      // instead of at the far left edge of the (possibly very wide) table.
      const stickyWrap = document.createElement('div');
      stickyWrap.className = 'nested-detail-inner';
      stickyWrap.appendChild(renderModel(value.node));
      detailTd.appendChild(stickyWrap);
      detailRow.appendChild(detailTd);
      tr.after(detailRow);
      btn.textContent = '\u25be ' + value.preview;
      btn.setAttribute('aria-expanded', 'true');
    };
    btn.setAttribute('aria-expanded', 'false');
    td.appendChild(btn);
    return td;
  }

  // `getTotal` is called every time the pager needs to know the current
  // (possibly filtered) row count, so filtering and paging can compose.
  function makePager(getTotal, onPageChange) {
    const pager = document.createElement('div');
    pager.className = 'pager';
    const prev = document.createElement('button');
    prev.textContent = '\u2190 Prev';
    const next = document.createElement('button');
    next.textContent = 'Next \u2192';
    const info = document.createElement('span');
    let page = 0;

    const pageCount = () => Math.max(1, Math.ceil(getTotal() / ROWS_PER_PAGE));

    const update = () => {
      const count = pageCount();
      if (page > count - 1) page = Math.max(0, count - 1);
      const total = getTotal();
      pager.style.display = count <= 1 ? 'none' : '';
      info.textContent = ` Page ${page + 1} / ${count} (${total} rows) `;
      prev.disabled = page === 0;
      next.disabled = page >= count - 1;
    };
    prev.onclick = () => {
      page = Math.max(0, page - 1);
      onPageChange();
      update();
    };
    next.onclick = () => {
      page = Math.min(pageCount() - 1, page + 1);
      onPageChange();
      update();
    };
    pager.appendChild(prev);
    pager.appendChild(info);
    pager.appendChild(next);
    update();
    return {
      element: pager,
      update,
      resetPage: () => {
        page = 0;
      },
      getPage: () => page,
    };
  }

  /** Case-insensitive substring filter matching Data Wrangler-style
   *  per-column search boxes: each non-empty filter must match its column. */
  function applyColumnFilters(nrow, columns, filters) {
    const anyActive = filters.some((f) => f);
    if (!anyActive) return { indices: Array.from({ length: nrow }, (_, i) => i), anyActive };
    const indices = [];
    for (let r = 0; r < nrow; r++) {
      let ok = true;
      for (let c = 0; c < columns.length; c++) {
        const f = filters[c];
        if (!f) continue;
        if (!cellText(columns[c].values[r]).toLowerCase().includes(f)) {
          ok = false;
          break;
        }
      }
      if (ok) indices.push(r);
    }
    return { indices, anyActive };
  }

  function makeFilterHeaderCell(columnLabel, onFilterChange) {
    const th = document.createElement('th');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'column-filter';
    input.placeholder = 'Filter\u2026';
    input.setAttribute('aria-label', `Filter ${columnLabel}`);
    input.addEventListener('input', () => onFilterChange(input.value.toLowerCase()));
    th.appendChild(input);
    return th;
  }

  function renderEmptyNotice(tbody, colSpan) {
    const row = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = colSpan;
    td.className = 'empty-notice';
    td.textContent = 'No rows match the current filter(s).';
    row.appendChild(td);
    tbody.appendChild(row);
  }

  function renderDataFrame(model) {
    const wrapper = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'meta';
    wrapper.appendChild(meta);

    const tableHolder = document.createElement('div');
    tableHolder.className = 'table-holder';
    wrapper.appendChild(tableHolder);

    const table = document.createElement('table');
    const thead = document.createElement('thead');

    const headRow = document.createElement('tr');
    headRow.appendChild(document.createElement('th'));
    model.columns.forEach((col) => {
      const th = document.createElement('th');
      th.textContent = col.name;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);

    const filters = model.columns.map(() => '');
    const filterRow = document.createElement('tr');
    filterRow.className = 'filter-row';
    filterRow.appendChild(document.createElement('th'));
    model.columns.forEach((col, c) => {
      filterRow.appendChild(
        makeFilterHeaderCell(col.name, (value) => {
          filters[c] = value;
          refresh();
        })
      );
    });
    thead.appendChild(filterRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    tableHolder.appendChild(table);

    let filteredIndices = [];

    function updateMeta() {
      const filtered = applyColumnFilters(model.nrow, model.columns, filters);
      filteredIndices = filtered.indices;
      meta.textContent =
        `data.frame: ${model.nrow} rows \u00d7 ${model.columns.length} columns` +
        (filtered.anyActive ? ` \u2014 ${filteredIndices.length} matching filter` : '');
    }

    function renderBody() {
      tbody.innerHTML = '';
      const page = pager.getPage();
      const start = page * ROWS_PER_PAGE;
      const end = Math.min(filteredIndices.length, start + ROWS_PER_PAGE);
      for (let i = start; i < end; i++) {
        const r = filteredIndices[i];
        const row = document.createElement('tr');
        const rowHeader = document.createElement('th');
        rowHeader.textContent = model.rowNames[r] ?? String(r + 1);
        rowHeader.scope = 'row';
        row.appendChild(rowHeader);
        model.columns.forEach((col) => {
          row.appendChild(makeCellElement(col.values[r], model.columns.length + 1));
        });
        tbody.appendChild(row);
      }
      if (filteredIndices.length === 0) {
        renderEmptyNotice(tbody, model.columns.length + 1);
      }
    }

    function refresh() {
      updateMeta();
      pager.resetPage();
      pager.update();
      renderBody();
    }

    updateMeta();
    const pager = makePager(() => filteredIndices.length, renderBody);
    renderBody();
    wrapper.appendChild(pager.element);
    return wrapper;
  }

  function renderMatrix(model) {
    const wrapper = document.createElement('div');
    const [nrow, ncol] = model.dim.length >= 2 ? model.dim : [model.dim[0], 1];
    const meta = document.createElement('div');
    meta.className = 'meta';
    wrapper.appendChild(meta);

    const tableHolder = document.createElement('div');
    tableHolder.className = 'table-holder';
    wrapper.appendChild(tableHolder);

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.appendChild(document.createElement('th'));
    const colLabels = [];
    for (let c = 0; c < ncol; c++) {
      const label = model.colNames ? model.colNames[c] : `[,${c + 1}]`;
      colLabels.push(label);
      const th = document.createElement('th');
      th.textContent = label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);

    const filters = new Array(ncol).fill('');
    const filterRow = document.createElement('tr');
    filterRow.className = 'filter-row';
    filterRow.appendChild(document.createElement('th'));
    for (let c = 0; c < ncol; c++) {
      const col = c;
      filterRow.appendChild(
        makeFilterHeaderCell(colLabels[col], (value) => {
          filters[col] = value;
          refresh();
        })
      );
    }
    thead.appendChild(filterRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    tableHolder.appendChild(table);

    // Column-major storage: build per-column value arrays once for filtering.
    const columns = [];
    for (let c = 0; c < ncol; c++) {
      const values = new Array(nrow);
      for (let r = 0; r < nrow; r++) values[r] = model.values[c * nrow + r];
      columns.push({ values });
    }

    let filteredIndices = [];

    function updateMeta() {
      const filtered = applyColumnFilters(nrow, columns, filters);
      filteredIndices = filtered.indices;
      meta.textContent =
        `matrix: ${model.dim.join(' \u00d7 ')}` +
        (filtered.anyActive ? ` \u2014 ${filteredIndices.length} matching filter` : '');
    }

    function renderBody() {
      tbody.innerHTML = '';
      const page = pager.getPage();
      const start = page * ROWS_PER_PAGE;
      const end = Math.min(filteredIndices.length, start + ROWS_PER_PAGE);
      for (let i = start; i < end; i++) {
        const r = filteredIndices[i];
        const row = document.createElement('tr');
        const rowHeader = document.createElement('th');
        rowHeader.textContent = model.rowNames ? model.rowNames[r] : `[${r + 1},]`;
        row.appendChild(rowHeader);
        for (let c = 0; c < ncol; c++) {
          const td = document.createElement('td');
          td.textContent = cellText(columns[c].values[r]);
          row.appendChild(td);
        }
        tbody.appendChild(row);
      }
      if (filteredIndices.length === 0) {
        renderEmptyNotice(tbody, ncol + 1);
      }
    }

    function refresh() {
      updateMeta();
      pager.resetPage();
      pager.update();
      renderBody();
    }

    updateMeta();
    const pager = makePager(() => filteredIndices.length, renderBody);
    renderBody();
    wrapper.appendChild(pager.element);
    return wrapper;
  }

  function renderVector(model) {
    const wrapper = document.createElement('div');
    const meta = document.createElement('div');
    meta.className = 'meta';
    wrapper.appendChild(meta);

    const tableHolder = document.createElement('div');
    tableHolder.className = 'table-holder';
    wrapper.appendChild(tableHolder);

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.appendChild(document.createElement('th'));
    const th = document.createElement('th');
    th.textContent = 'value';
    headRow.appendChild(th);
    thead.appendChild(headRow);

    let filter = '';
    const filterRow = document.createElement('tr');
    filterRow.className = 'filter-row';
    filterRow.appendChild(document.createElement('th'));
    filterRow.appendChild(
      makeFilterHeaderCell('value', (value) => {
        filter = value;
        refresh();
      })
    );
    thead.appendChild(filterRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    tableHolder.appendChild(table);

    let filteredIndices = [];

    function updateMeta() {
      if (!filter) {
        filteredIndices = Array.from({ length: model.length }, (_, i) => i);
        meta.textContent = `${model.rKind} vector, length ${model.length}`;
        return;
      }
      filteredIndices = [];
      for (let i = 0; i < model.length; i++) {
        if (cellText(model.values[i]).toLowerCase().includes(filter)) filteredIndices.push(i);
      }
      meta.textContent = `${model.rKind} vector, length ${model.length} \u2014 ${filteredIndices.length} matching filter`;
    }

    function renderBody() {
      tbody.innerHTML = '';
      const page = pager.getPage();
      const start = page * ROWS_PER_PAGE;
      const end = Math.min(filteredIndices.length, start + ROWS_PER_PAGE);
      for (let p = start; p < end; p++) {
        const i = filteredIndices[p];
        const row = document.createElement('tr');
        const rowHeader = document.createElement('th');
        rowHeader.textContent = model.names ? model.names[i] ?? String(i + 1) : String(i + 1);
        row.appendChild(rowHeader);
        const td = document.createElement('td');
        td.textContent = cellText(model.values[i]);
        row.appendChild(td);
        tbody.appendChild(row);
      }
      if (filteredIndices.length === 0) {
        renderEmptyNotice(tbody, 2);
      }
    }

    function refresh() {
      updateMeta();
      pager.resetPage();
      pager.update();
      renderBody();
    }

    updateMeta();
    const pager = makePager(() => filteredIndices.length, renderBody);
    renderBody();
    wrapper.appendChild(pager.element);
    return wrapper;
  }

  function renderScalar(model) {
    const div = document.createElement('div');
    div.className = 'scalar';
    div.textContent = model.label;
    return div;
  }

  function renderTree(model, depth) {
    depth = depth || 0;
    const details = document.createElement('details');
    details.open = depth < 1;
    const summary = document.createElement('summary');
    summary.textContent = model.label;
    details.appendChild(summary);
    const ul = document.createElement('ul');
    ul.className = 'tree-list';
    model.children.forEach((child) => {
      const li = document.createElement('li');
      const keySpan = document.createElement('span');
      keySpan.className = 'tree-key';
      keySpan.textContent = child.key + ': ';
      li.appendChild(keySpan);
      if (child.node.type === 'tree') {
        li.appendChild(renderTree(child.node, depth + 1));
      } else if (child.node.type === 'scalar') {
        const span = document.createElement('span');
        span.textContent = child.node.label;
        li.appendChild(span);
      } else {
        li.appendChild(renderInline(child.node));
      }
      ul.appendChild(li);
    });
    details.appendChild(ul);
    return details;
  }

  function renderInline(node) {
    if (node.type === 'vector') {
      const span = document.createElement('span');
      const preview = node.values.slice(0, 10).map(cellText).join(', ');
      span.textContent = `${node.rKind}[${node.length}]: ${preview}${node.values.length > 10 ? ', ...' : ''}`;
      return span;
    }
    if (node.type === 'dataframe') {
      const span = document.createElement('span');
      span.textContent = `data.frame: ${node.nrow} rows x ${node.columns.length} cols`;
      return span;
    }
    if (node.type === 'matrix') {
      const span = document.createElement('span');
      span.textContent = `matrix: ${node.dim.join(' x ')}`;
      return span;
    }
    const span = document.createElement('span');
    span.textContent = JSON.stringify(node);
    return span;
  }

  vscode.postMessage({ type: 'ready' });
})();
