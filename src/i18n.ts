export type Locale = 'ru' | 'en';

interface Message {
  ru: string;
  en: string;
}

const MESSAGES: Record<string, Message> = {
  'common.error': { ru: 'Ошибка', en: 'Error' },
  'row.title': { ru: 'Продолжить просмотр', en: 'Continue watching' },
  'row.removed': { ru: 'Удалено из продолжения просмотра', en: 'Removed from continue watching' },
  'row.damaged': { ru: 'запись повреждена', en: 'record is damaged' },
  'profiles.defaultName': { ru: 'Основной', en: 'Main' },
  'profiles.activeSaveError': { ru: 'Ошибка сохранения активного профиля', en: 'Failed to save active profile' },
  'profiles.nameRequired': { ru: 'Введите имя профиля', en: 'Enter a profile name' },
  'profiles.notFound': { ru: 'Профиль не найден', en: 'Profile not found' },
  'profiles.cannotDeleteDefault': { ru: 'Нельзя удалить основной профиль', en: 'Cannot delete the main profile' },
  'profiles.cannotDeleteLast': { ru: 'Нельзя удалить единственный профиль', en: 'Cannot delete the only profile' },
  'panel.profilesTitle': { ru: 'Профили', en: 'Profiles' },
  'panel.addTitle': { ru: 'Добавить профиль', en: 'Add profile' },
  'panel.addSubtitle': { ru: 'Новый профиль в базе', en: 'New profile in the database' },
  'panel.manageTitle': { ru: 'Управление профилями', en: 'Manage profiles' },
  'panel.manageSubtitle': { ru: 'Переименовать, удалить', en: 'Rename, delete' },
  'panel.profileTitle': { ru: 'Профиль «{name}»', en: 'Profile “{name}”' },
  'panel.rename': { ru: 'Переименовать', en: 'Rename' },
  'panel.makeDefault': { ru: 'Сделать основным', en: 'Make main' },
  'panel.delete': { ru: 'Удалить', en: 'Delete' },
  'panel.back': { ru: 'Назад', en: 'Back' },
  'panel.nameTitle': { ru: 'Имя профиля', en: 'Profile name' },
  'panel.playerOpen': { ru: 'Сначала закройте плеер', en: 'Close the player first' },
  'panel.createError': { ru: 'Ошибка создания профиля', en: 'Failed to create profile' },
  'panel.deleteTitle': { ru: 'Удалить профиль «{name}»?', en: 'Delete profile “{name}”?' },
  'panel.deleteConfirm': { ru: 'Удалить навсегда', en: 'Delete permanently' },
  'panel.deleteDesc': { ru: 'История профиля в базе будет удалена безвозвратно', en: 'The profile history in the database will be permanently deleted' },
  'panel.cancel': { ru: 'Отмена', en: 'Cancel' },
  'panel.deleteError': { ru: 'Ошибка удаления профиля', en: 'Failed to delete profile' },
  'sync.profilesReadError': { ru: 'Ошибка чтения профилей', en: 'Failed to read profiles' },
  'sync.historyReadError': { ru: 'Ошибка чтения истории', en: 'Failed to read history' },
  'sync.favoritesReadError': { ru: 'Ошибка чтения избранного', en: 'Failed to read favorites' },
  'sync.favoritesSaveError': { ru: 'Ошибка сохранения избранного', en: 'Failed to save favorites' },
  'sync.favoritesDeleteError': { ru: 'Ошибка удаления избранного', en: 'Failed to delete favorites' },
  'sync.readErrorPrefix': { ru: 'Ошибка чтения', en: 'Failed to read' },
  'sync.saveError': { ru: 'Ошибка сохранения', en: 'Save error' },
  'sync.deleteError': { ru: 'Ошибка удаления', en: 'Delete error' },
  'sync.profileDeleted': { ru: 'Профиль удалён — переключено на «{name}»', en: 'Profile deleted — switched to “{name}”' },
  'sync.playerOpen': { ru: 'Сначала закройте плеер', en: 'Close the player first' },
  'sync.unavailable': { ru: 'Синхронизация недоступна: проверьте настройки Watch Sync', en: 'Sync unavailable: check Watch Sync settings' },
  'sync.connectionChanged': { ru: 'Настройки подключения изменились', en: 'Connection settings changed' },
  'sync.configurePrompt': { ru: 'Для синхронизации укажите бэкенд, HTTPS-адрес базы и секретный ключ', en: 'To sync, specify the backend, HTTPS database URL and secret key' },
  'log.profileFallback': { ru: 'Переход на основной профиль', en: 'Switched to the main profile' },
  'player.damaged': { ru: 'запись повреждена', en: 'record is damaged' },
  'player.onlineTitle': { ru: 'Онлайн — {title}', en: 'Online — {title}' },
  'player.resuming': { ru: 'Продолжаем с {time}', en: 'Resuming from {time}' },
  'settings.connectionError': { ru: 'Ошибка подключения', en: 'Connection error' },
  'settings.connectionOk': { ru: 'Подключение работает', en: 'Connection works' },
  'settings.enabledTitle': { ru: 'Включить синхронизацию', en: 'Enable sync' },
  'settings.enabledDesc': { ru: 'Обмениваться прогрессом с другими устройствами.', en: 'Share watch progress with other devices.' },
  'settings.backendTitle': { ru: 'Бэкенд', en: 'Backend' },
  'settings.backendDesc': { ru: 'Выберите тип базы данных.', en: 'Choose the database type.' },
  'settings.urlTitle': { ru: 'URL базы', en: 'Database URL' },
  'settings.urlDesc': { ru: 'Адрес Firebase Realtime Database или PocketBase. Только HTTPS.', en: 'Firebase Realtime Database or PocketBase HTTPS address.' },
  'settings.keyTitle': { ru: 'Секретный ключ', en: 'Secret key' },
  'settings.keyDesc': { ru: 'Используйте одинаковое значение на всех устройствах.', en: 'Use the same value on all devices.' },
  'settings.keyPlaceholder': { ru: 'секретный ключ', en: 'secret key' },
  'settings.showRowTitle': { ru: 'Показывать строку «Продолжить просмотр»', en: 'Show “Continue watching” row' },
  'settings.showRowDesc': { ru: 'Показывать незавершённые фильмы и сериалы активного профиля.', en: 'Show unfinished movies and series of the active profile.' },
  'settings.hideCubTitle': { ru: 'Скрывать кнопку CUB в шапке', en: 'Hide CUB button in header' },
  'settings.hideCubDesc': { ru: 'Скрывать стандартную кнопку CUB в верхней строке; кнопка Watch Sync остаётся.', en: 'Hide the standard CUB button in the top bar; the Watch Sync button stays visible.' },
  'settings.debugTitle': { ru: 'Отладка', en: 'Debug' },
  'settings.debugDesc': { ru: 'Показывать ошибки чтения и проверить подключение при включении.', en: 'Show background read errors and test the connection when enabled.' },
};

export function currentLanguage(): Locale {
  try {
    if (typeof Lampa !== 'undefined' && Lampa && Lampa.Storage && typeof Lampa.Storage.get === 'function') {
      const stored: unknown = Lampa.Storage.get('language', 'ru');
      const code = typeof stored === 'string' ? stored.toLowerCase() : '';
      if (code === 'ru' || code.indexOf('ru-') === 0 || code.indexOf('ru_') === 0) return 'ru';
      return 'en';
    }
  } catch {
    // Fall back to Russian when the host storage is unavailable.
  }
  return 'ru';
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const entry = MESSAGES[key];
  const locale = currentLanguage();
  let text = entry ? entry[locale] : key;
  if (vars) {
    Object.keys(vars).forEach(name => {
      text = text.split('{' + name + '}').join(String(vars[name]));
    });
  }
  return text;
}
