// Окно просмотра Проводника: разбор форматов без браузера — ZIP (и имена в DOS-кодировке), Word,
// Excel, CSV, OpenDocument, PowerPoint, FB2, EPUB, TAR и GZip, ISO, RAR, PSD, TIFF, превью RAW,
// AIFF, MIDI, подсветка кода, команда «Открой …» и разделы бокового меню. Файлы собираются прямо в тесте.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openZip, sniffKind, hexRows, bytesSource, parseXml, find, textOf } from '../js/sections/explorer/fmt-core.js';
import { readDocx, readOdt, readFb2, readEpub, blocksText } from '../js/sections/explorer/fmt-docs.js';
import { readXlsx, readOds, parseCsv, csvDelimiter, colName, cellRef } from '../js/sections/explorer/fmt-sheets.js';
import { readPptx } from '../js/sections/explorer/fmt-slides.js';
import { openArchive } from '../js/sections/explorer/fmt-archives.js';
import { decodePsd, decodeTiff, largestJpeg, aiffToWav, parseMidi } from '../js/sections/explorer/fmt-media.js';
import { highlightLines } from '../js/sections/explorer/highlight.js';
import { parseCommand } from '../js/sections/explorer/intents.js';
import { menuOf } from '../js/sections/explorer/types.js';

const enc = new TextEncoder();
const bytes = (...parts) => {
  const arrs = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(arrs.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
const src = (u8, name = 'file') => bytesSource(name, u8);

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (u8) => { let c = 0xFFFFFFFF; for (const b of u8) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

/** ZIP без сжатия. files: [[имя, текст или байты, { raw — имя уже байтами без признака UTF-8 }]]. */
function zip(files) {
  const parts = [], dir = [];
  let off = 0;
  for (const [name, content, opt = {}] of files) {
    const nb = opt.raw || enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, c = crc32(data);
    const flags = opt.raw ? 0 : 0x800;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034B50, true); lh.setUint16(4, 20, true); lh.setUint16(6, flags, true); lh.setUint32(14, c, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(lh.buffer), nb, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014B50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, flags, true);
    cd.setUint32(16, c, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true); cd.setUint16(28, nb.length, true); cd.setUint32(42, off, true);
    dir.push(new Uint8Array(cd.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const size = dir.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054B50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, off, true);
  return bytes(...parts, ...dir, new Uint8Array(end.buffer));
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = (rels) => `<?xml version="1.0"?><Relationships>${rels.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"${ext ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;

test('ZIP: оглавление, чтение и имена в кодировке DOS', async () => {
  // «Отчёт.txt» в cp866 без признака UTF-8 — так пишет «Сжатая папка» Windows
  const cp866 = new Uint8Array([0x8E, 0xE2, 0xE7, 0xF1, 0xE2, 0x2E, 0x74, 0x78, 0x74]);
  const z = await openZip(src(zip([['папка/', ''], ['папка/заметка.md', '# Привет'], ['x', 'y', { raw: cp866 }]])));
  assert.deepEqual(z.entries.map((e) => e.name), ['папка/', 'папка/заметка.md', 'Отчёт.txt']);
  assert.equal(z.entries[0].dir, true);
  assert.equal(await z.text('папка/заметка.md'), '# Привет');
  assert.equal(z.find('ПАПКА/ЗАМЕТКА.MD').name, 'папка/заметка.md');
});

test('Word: заголовки, оформление, списки, таблица с объединением, ссылка, картинка', async () => {
  const doc = `<?xml version="1.0"?><w:document ${W}><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Введение</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Жирный</w:t></w:r><w:r><w:t xml:space="preserve"> и обычный</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Пункт</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Шаг</w:t></w:r></w:p>
    <w:tbl>
      <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Шапка</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>А</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Б</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>В</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
    <w:p><w:hyperlink r:id="rId9"><w:r><w:t>сайт</w:t></w:r></w:hyperlink></w:p>
    <w:p><w:r><w:drawing><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></w:drawing></w:r></w:p>
  </w:body></w:document>`;
  const numbering = `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>` +
    '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  const styles = `<w:styles ${W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`;
  const z = await openZip(src(zip([
    ['_rels/.rels', REL([['rId1', 'officeDocument', 'word/document.xml']])],
    ['word/document.xml', doc], ['word/numbering.xml', numbering], ['word/styles.xml', styles],
    ['word/_rels/document.xml.rels', REL([['rId5', 'image', 'media/image1.png'], ['rId9', 'hyperlink', 'https://example.com', true]])],
  ])));
  const { blocks } = await readDocx(z);
  assert.deepEqual(blocks.map((b) => b.k), ['h', 'p', 'li', 'li', 'table', 'p', 'img']);
  assert.equal(blocks[0].level, 1);
  assert.deepEqual(blocks[1].runs, [{ t: 'Жирный', b: true }, { t: ' и обычный' }]);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[3].ordered, true);
  const rows = blocks[4].rows;
  assert.equal(rows[0][0].colspan, 2);
  assert.equal(rows[1][0].rowspan, 2);
  assert.equal(rows[2].length, 1);
  assert.equal(blocks[5].runs[0].href, 'https://example.com');
  assert.equal(blocks[6].src, 'word/media/image1.png');
  assert.match(blocksText(blocks), /Введение[\s\S]*Шапка/);
});

test('OpenDocument: заголовок, жирный текст, список, пустые повторы ячеек таблицы', async () => {
  const content = '<office:document-content><office:automatic-styles><style:style style:name="T1"><style:text-properties fo:font-weight="bold"/></style:style>' +
    '<text:list-style style:name="L1"><text:list-level-style-number text:level="1"/></text:list-style></office:automatic-styles>' +
    '<office:body><office:text><text:h text:outline-level="2">Глава</text:h><text:p>Текст <text:span text:style-name="T1">важный</text:span><text:s text:c="2"/>конец</text:p>' +
    '<text:list text:style-name="L1"><text:list-item><text:p>Первый</text:p></text:list-item></text:list></office:text></office:body></office:document-content>';
  const { blocks } = await readOdt(await openZip(src(zip([['content.xml', content]]))));
  assert.deepEqual(blocks.map((b) => b.k), ['h', 'p', 'li']);
  assert.equal(blocks[0].level, 2);
  assert.deepEqual(blocks[1].runs, [{ t: 'Текст ' }, { t: 'важный', b: true }, { t: '  конец' }]);
  assert.equal(blocks[2].ordered, true);

  const sheet = '<office:document-content><office:body><office:spreadsheet><table:table table:name="Лист1">' +
    '<table:table-row><table:table-cell office:value-type="string"><text:p>Имя</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell><table:table-cell table:number-columns-repeated="16380"/></table:table-row>' +
    '<table:table-row table:number-rows-repeated="1048575"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>';
  const book = await readOds(await openZip(src(zip([['content.xml', sheet]]))));
  const s = await book.sheets[0].load();
  assert.equal(s.name, 'Лист1');
  assert.equal(s.width, 2);
  assert.equal(s.height, 1);
  assert.deepEqual(s.rows[0].map((c) => c.v), ['Имя', '3']);
  assert.equal(s.rows[0][1].num, true);
});

test('Excel: общие строки, числа по-русски, даты, проценты, логические, объединение', async () => {
  const z = await openZip(src(zip([
    ['_rels/.rels', REL([['rId1', 'officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', '<workbook><sheets><sheet name="Данные" sheetId="1" r:id="rId1"/><sheet name="Скрытый" sheetId="2" r:id="rId1" state="hidden"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', REL([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'sharedStrings', 'sharedStrings.xml'], ['rId3', 'styles', 'styles.xml']])],
    ['xl/sharedStrings.xml', '<sst><si><t>Имя</t></si><si><r><t>Сум</t></r><r><t>ма</t></r></si></sst>'],
    ['xl/styles.xml', '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="4"/><xf numFmtId="10"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2" s="1"><v>45000</v></c><c r="B2" s="2"><v>1234.5</v></c><c r="C2" s="3"><v>0.125</v></c><c r="D2" t="b"><v>1</v></c><c r="E2"><v>0.1</v></c></row>' +
      '</sheetData><mergeCells><mergeCell ref="A3:B4"/></mergeCells></worksheet>'],
  ])));
  const book = await readXlsx(z);
  assert.deepEqual(book.sheets.map((s) => [s.name, s.hidden]), [['Данные', false], ['Скрытый', true]]);
  const s = await book.sheets[0].load();
  assert.deepEqual(s.rows[0].map((c) => c.v), ['Имя', 'Сумма']);
  assert.equal(s.rows[1][0].v, '15.03.2023');
  assert.match(s.rows[1][1].v, /^1\s234,50$/u);
  assert.equal(s.rows[1][2].v, '12,50 %');
  assert.equal(s.rows[1][3].v, 'ИСТИНА');
  assert.equal(s.rows[1][4].v, '0,1');
  assert.deepEqual(s.merges, [{ r: 2, c: 0, rs: 2, cs: 2 }]);
  assert.equal(s.height, 4);
  assert.equal(colName(0) + colName(25) + colName(26) + colName(701), 'AZAAZZ');
  assert.deepEqual(cellRef('AB12'), { r: 11, c: 27 });
});

test('CSV: разделитель, кавычки и переводы строк внутри поля', () => {
  const text = 'город;сумма\n"Алматы; центр";"1\n200"\nМосква;3';
  assert.equal(csvDelimiter(text), ';');
  assert.deepEqual(parseCsv(text), [['город', 'сумма'], ['Алматы; центр', '1\n200'], ['Москва', '3']]);
  assert.equal(csvDelimiter('a,b,c\n1,2,3'), ',');
  assert.equal(csvDelimiter('a\tb\n1\t2'), '\t');
});

test('PowerPoint: заполнитель берёт место из макета, надпись — свои координаты и размер, картинка', async () => {
  const P = 'xmlns:p="p" xmlns:a="a" xmlns:r="r"';
  const z = await openZip(src(zip([
    ['_rels/.rels', REL([['rId1', 'officeDocument', 'ppt/presentation.xml']])],
    ['ppt/presentation.xml', `<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', REL([['rId2', 'slide', 'slides/slide1.xml']])],
    ['ppt/slides/slide1.xml', `<p:sld ${P}><p:cSld><p:spTree>` +
      '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>Заголовок</a:t></a:r></a:p></p:txBody></p:sp>' +
      '<p:sp><p:nvSpPr/><p:spPr><a:xfrm><a:off x="1219200" y="1371600"/><a:ext cx="4876800" cy="1828800"/></a:xfrm></p:spPr><p:txBody><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="2400" b="1"/><a:t>Текст</a:t></a:r></a:p></p:txBody></p:sp>' +
      '<p:pic><p:blipFill><a:blip r:embed="rId3"/></p:blipFill><p:spPr><a:xfrm><a:off x="6096000" y="0"/><a:ext cx="6096000" cy="3429000"/></a:xfrm></p:spPr></p:pic>' +
      '</p:spTree></p:cSld></p:sld>'],
    ['ppt/slides/_rels/slide1.xml.rels', REL([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId3', 'image', '../media/image1.png']])],
    ['ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout ${P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="1000000"/></a:xfrm></p:spPr></p:sp></p:spTree></p:cSld></p:sldLayout>`],
  ])));
  const deck = await readPptx(z);
  assert.equal(Math.round(deck.width), 960);
  const [title, body, pic] = deck.slides[0].shapes;
  assert.equal(title.kind, 'text');
  assert.equal(title.title, true);
  assert.equal(title.w, 1);
  assert.equal(title.paras[0].runs[0].t, 'Заголовок');
  assert.equal(body.x, 0.1);
  assert.equal(body.paras[0].size, 24);
  assert.equal(body.paras[0].align, 'center');
  assert.equal(body.paras[0].runs[0].b, true);
  assert.equal(pic.kind, 'img');
  assert.equal(pic.src, 'ppt/media/image1.png');
});

test('FB2 и EPUB: название, автор, главы, картинки', async () => {
  const fb = readFb2('<?xml version="1.0" encoding="utf-8"?><FictionBook xmlns:l="http://www.w3.org/1999/xlink"><description><title-info>' +
    '<author><first-name>Лев</first-name><last-name>Толстой</last-name></author><book-title>Война и мир</book-title></title-info></description>' +
    '<body><section><title><p>Часть первая</p></title><p>Текст <emphasis>курсивом</emphasis>.</p><image l:href="#c"/></section></body>' +
    '<binary id="c" content-type="image/png">iVBORw0KGgo=</binary></FictionBook>');
  assert.equal(fb.title, 'Война и мир');
  assert.equal(fb.author, 'Лев Толстой');
  assert.deepEqual(fb.blocks.map((b) => b.k), ['h', 'p', 'img']);
  assert.equal(fb.blocks[1].runs[1].i, true);
  assert.equal(fb.blocks[2].src, 'data:image/png;base64,iVBORw0KGgo=');

  const z = await openZip(src(zip([
    ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'],
    ['OEBPS/content.opf', '<package><metadata><dc:title>Книга</dc:title><dc:creator>Автор</dc:creator></metadata>' +
      '<manifest><item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>'],
    ['OEBPS/text/ch1.xhtml', '<html><head><title>x</title><style>p{}</style></head><body><h1>Глава 1</h1><p>Абзац <b>жирный</b></p><ul><li>раз</li><li>два<ul><li>вложенный</li></ul></li></ul><p><img src="../img/a.png"/></p><script>alert(1)</script></body></html>'],
  ])));
  const book = await readEpub(z);
  assert.equal(book.title, 'Книга');
  assert.equal(book.chapters[0].title, 'Глава 1');
  const kinds = book.chapters[0].blocks.map((b) => b.k + (b.level ?? ''));
  assert.deepEqual(kinds, ['h1', 'p', 'li0', 'li0', 'li1', 'img']);
  assert.equal(book.chapters[0].blocks[5].src, 'OEBPS/img/a.png');
  assert.ok(!JSON.stringify(book).includes('alert'));
});

function tarFile(name, content, type = '0') {
  const h = new Uint8Array(512);
  const put = (o, s) => h.set(enc.encode(s), o);
  const data = enc.encode(content);
  put(0, name); put(100, '0000644\0'); put(124, `${data.length.toString(8).padStart(11, '0')}\0`); put(136, '14000000000\0');
  h[156] = type.charCodeAt(0); put(257, 'ustar\0'); put(263, '00');
  put(148, '        ');
  const sum = h.reduce((a, b) => a + b, 0);
  put(148, `${sum.toString(8).padStart(6, '0')}\0 `);
  const pad = new Uint8Array(Math.ceil(data.length / 512) * 512);
  pad.set(data);
  return bytes(h, pad);
}

async function gzip(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

test('TAR внутри GZip и одиночный файл в GZip', async () => {
  const tar = bytes(tarFile('папка/', '', '5'), tarFile('папка/привет.txt', 'Привет, мир'), new Uint8Array(1024));
  const r = await openArchive(src(await gzip(tar), 'проект.tar.gz'), 'gz');
  assert.deepEqual(r.entries.map((e) => [e.name, e.dir, e.size]), [['папка/', true, 0], ['папка/привет.txt', false, 20]]);
  assert.equal(new TextDecoder().decode(await r.entries[1].read()), 'Привет, мир');
  const single = await openArchive(src(await gzip(enc.encode('{"a":1}')), 'data.json.gz'), 'gz');
  assert.equal(single.single.name, 'data.json');
  assert.equal(new TextDecoder().decode(single.single.bytes), '{"a":1}');
});

test('ISO 9660: папка и файл, чтение содержимого', async () => {
  const S = 2048, img = new Uint8Array(22 * S);
  const rec = (name, lba, size, dir) => {
    const nb = typeof name === 'string' ? enc.encode(name) : name;
    const len = 33 + nb.length + (nb.length % 2 ? 0 : 1);
    const r = new Uint8Array(len), v = new DataView(r.buffer);
    r[0] = len; v.setUint32(2, lba, true); v.setUint32(10, size, true); r[18] = 126; r[19] = 1; r[20] = 1; r[25] = dir ? 2 : 0; r[32] = nb.length; r.set(nb, 33);
    return r;
  };
  const pvd = img.subarray(16 * S, 17 * S);
  pvd[0] = 1; pvd.set(enc.encode('CD001'), 1); pvd[6] = 1;
  pvd.set(rec(new Uint8Array([0]), 18, S, true), 156);
  img[17 * S] = 255; img.set(enc.encode('CD001'), 17 * S + 1);
  let p = 18 * S;
  for (const r of [rec(new Uint8Array([0]), 18, S, true), rec(new Uint8Array([1]), 18, S, true), rec('DOCS', 19, S, true), rec('README.TXT;1', 20, 5, false)]) { img.set(r, p); p += r.length; }
  p = 19 * S;
  for (const r of [rec(new Uint8Array([0]), 19, S, true), rec(new Uint8Array([1]), 18, S, true), rec('A.MD;1', 21, 3, false)]) { img.set(r, p); p += r.length; }
  img.set(enc.encode('hello'), 20 * S);
  img.set(enc.encode('# a'), 21 * S);
  const r = await openArchive(src(img, 'disk.iso'), 'iso');
  assert.deepEqual(r.entries.map((e) => e.name), ['DOCS/', 'DOCS/A.MD', 'README.TXT']);
  assert.equal(new TextDecoder().decode(await r.entries[2].read()), 'hello');
});

test('RAR 5: список файлов без распаковки', async () => {
  const vint = (n) => { const out = []; do { let b = n & 0x7F; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return out; };
  const block = (fields) => { const body = fields.flat(); return [0, 0, 0, 0, ...vint(body.length), ...body]; };
  const name = [...enc.encode('документ.txt')];
  const rar = new Uint8Array([
    0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00,
    ...block([vint(1), vint(0), vint(0)]),
    ...block([vint(2), vint(0), vint(0), vint(1234), vint(0), vint(0), vint(0), vint(name.length), name]),
    ...block([vint(5), vint(0), vint(0)]),
  ]);
  assert.equal(sniffKind(rar), 'rar');
  const r = await openArchive(src(rar, 'a.rar'), 'rar');
  assert.deepEqual(r.entries.map((e) => [e.name, e.size]), [['документ.txt', 1234]]);
  assert.equal(r.listOnly, true);
});

test('PSD и TIFF без сжатия → пиксели', async () => {
  const psd = new Uint8Array(26 + 4 * 3 + 2 + 12);
  const v = new DataView(psd.buffer);
  psd.set(enc.encode('8BPS')); v.setUint16(4, 1); v.setUint16(12, 3); v.setUint32(14, 2); v.setUint32(18, 2); v.setUint16(22, 8); v.setUint16(24, 3);
  psd.set([255, 0, 0, 10, /* G */ 0, 255, 0, 20, /* B */ 0, 0, 255, 30], 40);
  const p = decodePsd(psd);
  assert.deepEqual([p.width, p.height], [2, 2]);
  assert.deepEqual([...p.rgba.slice(0, 8)], [255, 0, 0, 255, 0, 255, 0, 255]);
  assert.deepEqual([...p.rgba.slice(12, 16)], [10, 20, 30, 255]);

  const tif = new Uint8Array(8 + 2 + 9 * 12 + 4 + 6 + 12);
  const t = new DataView(tif.buffer);
  tif.set(enc.encode('II*\0')); t.setUint32(4, 8, true); t.setUint16(8, 9, true);
  const bpsAt = 8 + 2 + 9 * 12 + 4, dataAt = bpsAt + 6;
  [[256, 3, 1, 2], [257, 3, 1, 2], [258, 3, 3, bpsAt], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, dataAt], [277, 3, 1, 3], [278, 3, 1, 2], [279, 4, 1, 12]]
    .forEach(([tag, type, count, value], i) => { const e = 10 + i * 12; t.setUint16(e, tag, true); t.setUint16(e + 2, type, true); t.setUint32(e + 4, count, true); if (type === 3 && count === 1) t.setUint16(e + 8, value, true); else t.setUint32(e + 8, value, true); });
  t.setUint16(bpsAt, 8, true); t.setUint16(bpsAt + 2, 8, true); t.setUint16(bpsAt + 4, 8, true);
  tif.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], dataAt);
  const q = await decodeTiff(tif);
  assert.deepEqual([q.width, q.height], [2, 2]);
  assert.deepEqual([...q.rgba.slice(12, 16)], [10, 11, 12, 255]);
});

test('RAW: самое крупное встроенное JPEG-превью', () => {
  const small = bytes([0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 2, 0xFF, 0xDA, 0, 2], new Uint8Array(100).fill(7), [0xFF, 0xD9]);
  const big = bytes([0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 2, 0xFF, 0xDA, 0, 2], new Uint8Array(9000).fill(5), [0xFF, 0x00, 1, 0xFF, 0xD9]);
  const raw = bytes(new Uint8Array(300).fill(1), small, new Uint8Array(50), big, new Uint8Array(70).fill(9));
  const jpg = largestJpeg(raw);
  assert.equal(jpg.length, big.length);
  assert.deepEqual([...jpg.slice(-2)], [0xFF, 0xD9]);
});

test('AIFF → WAV и MIDI → ноты', () => {
  const ssnd = [0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x02, 0x03, 0x04];
  const comm = [0, 1, 0, 0, 0, 2, 0, 16, 0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0];
  const chunk = (id, body) => [...enc.encode(id), 0, 0, 0, body.length, ...body];
  const body = [...enc.encode('AIFF'), ...chunk('COMM', comm), ...chunk('SSND', ssnd)];
  const aiff = new Uint8Array([...enc.encode('FORM'), 0, 0, 0, body.length, ...body]);
  const r = aiffToWav(aiff);
  assert.equal(r.rate, 44100);
  assert.equal(new TextDecoder().decode(r.wav.slice(0, 4)), 'RIFF');
  assert.deepEqual([...r.wav.slice(44)], [0x02, 0x01, 0x04, 0x03]);

  const trk = [0, 0xFF, 0x51, 3, 0x07, 0xA1, 0x20, 0, 0xC0, 0, 0, 0x90, 60, 100, 0x60, 0x80, 60, 0, 0, 0x90, 62, 100, 0x30, 62, 0, 0, 0xFF, 0x2F, 0];
  const mid = new Uint8Array([...enc.encode('MThd'), 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, ...enc.encode('MTrk'), 0, 0, 0, trk.length, ...trk]);
  const m = parseMidi(mid);
  assert.deepEqual(m.notes.map((n) => [n.t, n.d, n.note]), [[0, 0.5, 60], [0.5, 0.25, 62]]);
  assert.deepEqual(m.instruments, ['Фортепиано']);
});

test('подсветка кода, байты, сигнатуры и XML', () => {
  const lines = highlightLines('const a = "x"; // c\nreturn 1', 'js');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /<span class="hl-k">const<\/span>/);
  assert.match(lines[0], /<span class="hl-s">&quot;x&quot;<\/span>/);
  assert.match(lines[0], /<span class="hl-c">\/\/ c<\/span>/);
  assert.match(highlightLines('<a href="x">т</a>', 'html')[0], /hl-a">href/);
  assert.match(highlightLines('# коммент\nx = 1', 'py')[0], /hl-c/);
  assert.equal(highlightLines('<b>', 'unknown')[0], '&lt;b&gt;');
  assert.deepEqual(hexRows(enc.encode('AB'))[0], { off: '00000000', hex: '41 42', txt: 'AB' });
  assert.equal(sniffKind(new Uint8Array([0x89, 0x50, 0x4E, 0x47])), 'image');
  assert.equal(sniffKind(enc.encode('%PDF-1.7')), 'pdf');
  assert.equal(sniffKind(enc.encode('MZ\x90\0')), 'pe');
  assert.equal(sniffKind(enc.encode('просто текст')), 'text');
  const x = parseXml('<a x="1 &amp; 2"><b>т&lt;е</b><br><c/>хвост</a>');
  assert.equal(find(x, 'a').attrs.x, '1 & 2');
  assert.equal(textOf(find(x, 'a')), 'т<ехвост');
});

test('«Открой …» сразу открывает найденный файл', () => {
  assert.equal(parseCommand('Открой последний PDF').open, true);
  assert.equal(parseCommand('Найди последний PDF').open, false);
  assert.equal(parseCommand('Открой мне секрет хорошего сна').open, false);
});

test('Боковое меню: редкие разделы появляются вместе с файлами', () => {
  const places = (count, place = 'all') => menuOf(new Map(Object.entries(count)), place)
    .map((m) => (m.kids && m.kids.length ? `${m.place}(${m.kids.map((k) => k.place).join(',')})` : m.place));
  assert.deepEqual(places({}), ['image', 'document']);
  assert.deepEqual(places({ pdf: 2, video: 1 }), ['image', 'document', 'pdf', 'video']);
  assert.deepEqual(places({ css: 1, python: 3 }), ['image', 'document', 'group:code(css,python)']);
  const code = menuOf(new Map([['css', 1], ['python', 3]]), 'all').find((m) => m.place === 'group:code');
  assert.equal(code.n, 4);
  // открытый раздел не пропадает, пока из него не ушли
  assert.deepEqual(places({}, 'font'), ['image', 'document', 'font']);
  assert.deepEqual(places({}, 'group:code'), ['image', 'document', 'group:code']);
  assert.deepEqual(places({}, 'js'), ['image', 'document', 'group:code(js)']);
});
