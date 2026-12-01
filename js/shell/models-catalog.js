/* OmniArchive — каталог моделей.
 * STT_MODEL — обязательная встроенная модель распознавания речи для голосового ввода.
 * CATALOG — рекомендованные языковые модели: формат GGUF, квантование Q4_K_M, загрузка с Hugging Face.
 * size — точный размер файла в байтах (по данным Hugging Face, ноябрь 2026), ram — сколько
 * оперативной памяти желательно. Список можно свободно дополнять.
 */
const hf = (repo, file) => `https://huggingface.co/${repo}/resolve/main/${file}`;

export const STT_MODEL = {
  id: 'stt',
  name: 'GigaAM-v3',
  desc: 'Распознавание речи для голосового ввода: GigaAM-v3 — русский, Whisper — другие языки. Встроены в приложение и работают без интернета; текст появляется по ходу речи.',
};

export const CATALOG = [
  {
    id: 'qwen3.5-2b', name: 'Qwen3.5 2B', tag: 'Лёгкая', ram: 4, size: 1280835840,
    desc: 'Быстрые ответы даже на слабых компьютерах',
    file: 'Qwen3.5-2B-Q4_K_M.gguf', url: hf('unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q4_K_M.gguf'),
  },
  {
    id: 'qwen3.5-4b', name: 'Qwen3.5 4B', tag: 'Рекомендуем', ram: 8, size: 2740937888,
    desc: 'Лучший баланс скорости и качества, хорошо понимает русский',
    file: 'Qwen3.5-4B-Q4_K_M.gguf', url: hf('unsloth/Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q4_K_M.gguf'),
  },
  {
    id: 'gemma-4-e4b', name: 'Gemma 4 E4B', ram: 10, size: 4977171584,
    desc: 'Модель Google: аккуратные ответы и работа с длинными текстами',
    file: 'gemma-4-E4B-it-Q4_K_M.gguf', url: hf('unsloth/gemma-4-E4B-it-GGUF', 'gemma-4-E4B-it-Q4_K_M.gguf'),
  },
  {
    id: 'yandexgpt-5-lite-8b', name: 'YandexGPT 5 Lite 8B', ram: 10, size: 4920741184,
    desc: 'Русскоязычная модель Яндекса',
    file: 'YandexGPT-5-Lite-8B-instruct-Q4_K_M.gguf',
    url: hf('yandex/YandexGPT-5-Lite-8B-instruct-GGUF', 'YandexGPT-5-Lite-8B-instruct-Q4_K_M.gguf'),
  },
  {
    id: 'qwen3.5-9b', name: 'Qwen3.5 9B', ram: 12, size: 5680522464,
    desc: 'Точнее и подробнее — для мощных компьютеров',
    file: 'Qwen3.5-9B-Q4_K_M.gguf', url: hf('unsloth/Qwen3.5-9B-GGUF', 'Qwen3.5-9B-Q4_K_M.gguf'),
  },
  {
    id: 'gemma-4-12b', name: 'Gemma 4 12B', tag: 'Мощная', ram: 16, size: 7121861440,
    desc: 'Самая сильная в списке, желательна видеокарта',
    file: 'gemma-4-12b-it-Q4_K_M.gguf', url: hf('unsloth/gemma-4-12b-it-GGUF', 'gemma-4-12b-it-Q4_K_M.gguf'),
  },
];
