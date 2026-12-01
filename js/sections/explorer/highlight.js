/* OmniArchive · Проводник — подсветка кода для окна просмотра (без DOM).
 *
 * Тема однотонная, поэтому подсветка — оттенками и начертанием: ключевые слова ярче, строки тише,
 * комментарии приглушены. highlightLines(text, ext) → строки HTML (весь текст экранирован).
 */
import { esc } from '../../core/util.js';

const set = (s) => new Set(s.split(/\s+/).filter(Boolean));

const KW_C = set(`abstract as async await break case catch class const continue debugger default delete do else enum export
  extends false final finally for from function get if implements import in instanceof interface let new null of package private
  protected public readonly return set static super switch this throw throws true try type typeof undefined var void while with
  yield auto char double float int long short signed unsigned struct union typedef sizeof extern register volatile goto inline
  namespace using template typename virtual override nullptr bool operator friend explicit mutable constexpr noexcept include
  define ifdef ifndef endif pragma base checked decimal event fixed foreach implicit internal is lock object out params ref sbyte
  sealed stackalloc string uint ulong unchecked unsafe ushort where partial chan defer fallthrough func go map range select crate
  dyn fn impl loop match mod move mut pub self Self trait use fun val when companion data lateinit init by guard extension protocol
  inout some any echo elseif endif endforeach require require_once include_once declare satisfies keyof infer never unknown`);
const KW_PY = set(`False None True and as assert async await break class continue def del elif else except finally for from
  global if import in is lambda nonlocal not or pass raise return try while with yield match case self print`);
const KW_SH = set(`if then else elif fi for while until do done case esac function return in select local export readonly
  declare unset shift exit break continue true false null yes no on off def end class module begin rescue ensure require
  unless elsif and or not nil FROM RUN CMD ENTRYPOINT COPY ADD ENV ARG WORKDIR EXPOSE VOLUME USER LABEL`);
const KW_SQL = set(`select from where and or not insert into values update set delete create table index view primary key
  foreign references join left right inner outer full cross on group by order having limit offset as distinct union all null is
  in like between exists case when then else end drop alter add column int integer bigint smallint varchar char text date time
  timestamp boolean bool default unique check constraint begin commit rollback transaction declare return returns function
  procedure trigger if asc desc count sum avg min max coalesce with recursive serial real numeric float double`);
const KW_BAT = set('echo set if else goto call exit for in do not exist errorlevel defined equ neq lss leq gtr geq setlocal endlocal shift pause cd start');
const KW_PS = set('function param if else elseif foreach for while do until switch return try catch finally throw begin process end trap break continue filter class enum');
const KW_VB = set('dim set if then else elseif end sub function call for each next while wend do loop until select case with private public const new nothing true false and or not byval byref as option explicit on error resume');
const KW_LUA = set('local function end if then else elseif for in do while repeat until return nil true false and or not break goto');
const KW_JSON = set('true false null');

// правило: [класс, исходник без захватывающих групп]; класс 'w' — слово (ключевое или нет)
const STR_C = `"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"?|'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'?|\`(?:\\\\[\\s\\S]|[^\`\\\\])*\`?`;
const NUM = '\\b(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)[a-zA-Z]*\\b';
const RULES = {
  c: [['c', '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)'], ['s', STR_C], ['n', NUM], ['a', '@[A-Za-z_][\\w.]*'], ['w', '[A-Za-z_$][\\w$]*']],
  py: [['c', '#[^\\n]*'], ['s', `[rbuRBUfF]{0,2}(?:"""[\\s\\S]*?(?:"""|$)|'''[\\s\\S]*?(?:'''|$)|"(?:\\\\.|[^"\\\\\\n])*"?|'(?:\\\\.|[^'\\\\\\n])*'?)`], ['n', NUM], ['a', '@[A-Za-z_][\\w.]*'], ['w', '[A-Za-z_]\\w*']],
  sh: [['c', '#[^\\n]*'], ['s', '"(?:\\\\.|[^"\\\\])*"?|\'[^\']*\'?'], ['a', '\\$\\{[^}\\n]*\\}|\\$\\w+|^[ \\t-]*[\\w.-]+(?=\\s*:(?:\\s|$))'], ['n', NUM], ['w', '[A-Za-z_][\\w-]*']],
  ini: [['c', '^\\s*[;#][^\\n]*'], ['k', '^\\s*\\[[^\\]\\n]+\\]'], ['a', '^[^=:\\n\\[;#]+(?=[=:])'], ['s', '"[^"\\n]*"?'], ['n', NUM]],
  css: [['c', '\\/\\*[\\s\\S]*?(?:\\*\\/|$)'], ['s', STR_C], ['k', '@[\\w-]+|!important'], ['a', '[\\w-]+(?=\\s*:(?!:))'], ['n', '#[\\da-fA-F]{3,8}\\b|-?\\d*\\.?\\d+(?:%|[a-z]+)?']],
  markup: [['c', '<!--[\\s\\S]*?(?:-->|$)'], ['k', '<!DOCTYPE[^>]*>|<\\/?[\\w:.-]+|\\/?>'], ['a', '[\\w:.@-]+(?=\\s*=)'], ['s', '"[^"]*"?|\'[^\']*\'?'], ['n', '&#?\\w+;']],
  sql: [['c', '--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)'], ['s', "'(?:''|[^'])*'?"], ['n', NUM], ['w', '[A-Za-z_]\\w*']],
  json: [['a', '"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)'], ['s', '"(?:\\\\.|[^"\\\\\\n])*"?'], ['n', '-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?'], ['w', '[A-Za-z_]\\w*'], ['c', '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)']],
  bat: [['c', '^\\s*(?:@?rem\\b|::)[^\\n]*'], ['k', '^\\s*:[\\w-]+'], ['a', '%[\\w~:]+%?|![\\w]+!'], ['s', '"[^"\\n]*"?'], ['w', '[A-Za-z_]\\w*']],
  ps: [['c', '<#[\\s\\S]*?(?:#>|$)|#[^\\n]*'], ['s', '"(?:`.|[^"`])*"?|\'[^\']*\'?'], ['a', '\\$[\\w:]+|-[A-Za-z]\\w*'], ['n', NUM], ['w', '[A-Za-z_]\\w*']],
  vb: [['c', "'[^\\n]*|\\brem\\b[^\\n]*"], ['s', '"(?:""|[^"\\n])*"?'], ['n', NUM], ['w', '[A-Za-z_]\\w*']],
  lua: [['c', '--\\[\\[[\\s\\S]*?(?:\\]\\]|$)|--[^\\n]*'], ['s', STR_C + '|\\[\\[[\\s\\S]*?(?:\\]\\]|$)'], ['n', NUM], ['w', '[A-Za-z_]\\w*']],
  tex: [['c', '%[^\\n]*'], ['k', '\\\\[A-Za-z@]+'], ['a', '[{}\\[\\]]'], ['n', '\\$[^$\\n]*\\$']],
  md: [['k', '^#{1,6} [^\\n]*'], ['s', '`[^`\\n]+`|^```[^\\n]*'], ['a', '\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__'], ['c', '^> [^\\n]*'], ['n', '\\[[^\\]\\n]*\\]\\([^)\\n]*\\)']],
};
const WORDS = { c: KW_C, py: KW_PY, sh: KW_SH, sql: KW_SQL, json: KW_JSON, bat: KW_BAT, ps: KW_PS, vb: KW_VB, lua: KW_LUA };
const CASELESS = new Set(['sql', 'bat', 'ps', 'vb']);

const FAMILY = {};
const fam = (f, exts) => { for (const e of exts.split(' ')) FAMILY[e] = f; };
fam('c', 'js mjs cjs jsx ts tsx mts cts java c h cpp cc cxx hpp hh cs go rs kt kts swift dart php scala groovy gradle proto jsonc json5 gql graphql');
fam('py', 'py pyw');
fam('sh', 'sh bash zsh fish rb yaml yml toml conf env r pl dockerfile makefile mk cmake gitignore gitattributes editorconfig npmrc prettierrc eslintrc lock');
fam('ini', 'ini cfg properties');
fam('css', 'css scss sass less styl');
fam('markup', 'html htm xhtml shtml xml svg vue svelte astro xaml csproj config plist');
fam('sql', 'sql');
fam('json', 'json ipynb');
fam('bat', 'bat cmd');
fam('ps', 'ps1 psm1');
fam('vb', 'vb vbs');
fam('lua', 'lua');
fam('tex', 'tex');
fam('md', 'md markdown');

const compiled = new Map();
function tokenizer(f) {
  if (compiled.has(f)) return compiled.get(f);
  const rules = RULES[f];
  const re = new RegExp(rules.map(([, src]) => `(${src})`).join('|'), CASELESS.has(f) ? 'gmi' : 'gm');
  const words = WORDS[f];
  const caseless = CASELESS.has(f);
  const run = (text) => {
    const out = [];
    let last = 0, m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      if (m.index > last) out.push([null, text.slice(last, m.index)]);
      let cls = null;
      for (let i = 0; i < rules.length; i++) if (m[i + 1] !== undefined) { cls = rules[i][0]; break; }
      if (cls === 'w') cls = words && words.has(caseless ? m[0].toLowerCase() : m[0]) ? 'k' : /^[A-Z][a-z0-9]+[A-Z]?\w*$/.test(m[0]) && f !== 'sql' ? 't' : null;
      out.push([cls, m[0]]);
      last = re.lastIndex;
    }
    if (last < text.length) out.push([null, text.slice(last)]);
    return out;
  };
  compiled.set(f, run);
  return run;
}

/** Язык подсветки по расширению (или null — без подсветки). */
export const langOf = (ext) => FAMILY[String(ext || '').toLowerCase()] || null;

/** Текст → строки HTML с подсветкой. */
export function highlightLines(text, ext) {
  const f = langOf(ext);
  const tokens = f ? tokenizer(f)(text) : [[null, text]];
  const lines = [];
  let cur = '';
  for (const [cls, t] of tokens) {
    const parts = t.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i) { lines.push(cur); cur = ''; }
      if (parts[i]) cur += cls ? `<span class="hl-${cls}">${esc(parts[i])}</span>` : esc(parts[i]);
    }
  }
  lines.push(cur);
  return lines;
}
