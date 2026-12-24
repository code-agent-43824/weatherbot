import { fetchJsonWithTimeout } from './http.js';
import { botToken } from './config.js';

const telegramMaxLen = 4096;

export async function callTelegram(method, payload, { signal } = {}) {
  const data = await fetchJsonWithTimeout(`https://api.telegram.org/bot${botToken}/${method}`, {
    signal,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }, method === 'getUpdates' ? (Number(payload.timeout || 30) + 10) * 1000 : 15_000);
  if (!data.ok) throw new Error(`${method} failed: ${data.description || 'unknown Telegram error'}`);
  return data.result;
}

// Telegram отказал из-за самого чата: бот заблокирован, чат не найден. Повтор через
// полминуты этого не изменит, в отличие от обрыва, 429 и 5xx.
export function isChatRefusal(error) {
  return error?.status === 400 || error?.status === 403;
}

const mainRows = [['Прогноз', 'Сценарии'], ['Регулярный', 'Изменить'], ['Сброс', 'Помощь']];

export function choiceKeyboard(rows) {
  return { keyboard: rows.map((row) => row.map((button) => (typeof button === 'string' ? { text: button } : button))), resize_keyboard: true };
}

export function mainKeyboard() {
  return { ...choiceKeyboard(mainRows), is_persistent: true };
}

// Telegram разрешает такую кнопку только в личных чатах.
export const locationButton = { text: 'Отправить геопозицию', request_location: true };

// Вопрос настройки: готовые ответы сверху, обычные кнопки остаются под ними.
export function setupKeyboard(rows = []) {
  return choiceKeyboard([...rows, ...mainRows]);
}

export const resetConfirmText = 'Да, удалить всё';
export const resetCancelText = 'Отмена';

export function resetKeyboard() {
  return choiceKeyboard([[resetConfirmText, resetCancelText]]);
}

export async function registerBotCommands() {
  await callTelegram('setMyCommands', {
    commands: [
      { command: 'intro', description: 'Как работает бот' },
      { command: 'regular', description: 'Добавить регулярный маршрут' },
      { command: 'edit', description: 'Изменить время, дни и пороги' },
      { command: 'scenarios', description: 'Показать сценарии' },
      { command: 'forecast', description: 'Получить прогноз сейчас' },
      { command: 'stop', description: 'Остановить отправки' },
      { command: 'reset', description: 'Удалить все сценарии' },
      { command: 'help', description: 'Краткая справка' },
    ],
  });
}

export function splitMessage(text, maxLen = telegramMaxLen) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let pos = 0;
  while (pos < text.length) {
    let end = Math.min(pos + maxLen, text.length);
    let next = end;
    if (end < text.length) {
      const lastNewline = text.lastIndexOf('\n', end);
      // Режем по переводу строки и сам перевод выбрасываем: он становится границей
      // сообщений, а иначе следующий кусок открывался бы пустой строкой.
      if (lastNewline > pos) {
        end = lastNewline;
        next = end + 1;
      }
    }
    chunks.push(text.slice(pos, end));
    pos = next;
  }
  return chunks;
}

export async function sendMessage(chatId, text, options = {}) {
  const chunks = splitMessage(text);
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    await callTelegram('sendMessage', {
      chat_id: chatId,
      text: chunks[i],
      disable_web_page_preview: true,
      reply_markup: isLast ? (options.reply_markup || mainKeyboard()) : undefined,
    });
  }
}
