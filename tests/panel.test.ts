import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfilePanel } from '../src/panel';
import type { Callback, HttpError, Profile } from '../src/types';
import type { ProfileActions } from '../src/sync';
import { createHost } from './helpers/host';

let host: ReturnType<typeof createHost>;
let profiles: Profile[];
let defaultId: string | null;
let activeId: string;
let canSwitch: boolean;
let createError: HttpError | null;
let renameError: HttpError | null;
let setDefaultError: HttpError | null;
let removeError: HttpError | null;
let removeActiveSwitched: boolean;
let notify: ReturnType<typeof vi.fn>;
let actions: ProfileActions;
let panel: ProfilePanel;

function lastSelect(): any {
  return host.selectCalls[host.selectCalls.length - 1];
}

function openPanel(): any {
  host.$('.lws-profile-btn').trigger('hover:enter');
  return lastSelect();
}

function itemByType(opts: any, type: string): any {
  return opts.items.find((item: any) => item.type === type);
}

function itemByAction(opts: any, action: string): any {
  return opts.items.find((item: any) => item.action === action);
}

function openProfileMenu(profileId: string): any {
  panel.mount();
  let opts = openPanel();
  opts.onSelect(itemByType(opts, 'manage'));
  opts = lastSelect();
  const entry = opts.items.find((item: any) => item.profileId === profileId);
  opts.onSelect(entry);
  return lastSelect();
}

function openDeleteConfirm(profileId = 'p2'): any {
  let opts = openProfileMenu(profileId);
  opts.onSelect(itemByAction(opts, 'delete'));
  return lastSelect();
}

beforeEach(() => {
  host = createHost();
  profiles = [
    { id: 'p1', name: 'Алексей', avatar: 'a1', createdAt: 1 },
    { id: 'p2', name: 'Мария', avatar: 'a2', createdAt: 2 },
  ];
  defaultId = 'p1';
  activeId = 'p1';
  canSwitch = true;
  createError = null;
  renameError = null;
  setDefaultError = null;
  removeError = null;
  removeActiveSwitched = false;
  notify = vi.fn();
  actions = {
    getProfiles: vi.fn(() => profiles),
    getDefaultId: vi.fn(() => defaultId),
    getActiveId: vi.fn(() => activeId),
    switchActive: vi.fn((id: string) => {
      if (!canSwitch) return false;
      activeId = id;
      return true;
    }),
    create: vi.fn((name: string, cb: Callback<Profile>) => {
      if (createError) {
        cb(createError);
        return;
      }
      const created: Profile = {
        id: 'p' + (profiles.length + 1),
        name,
        avatar: 'a' + ((profiles.length % 6) + 1),
        createdAt: 100 + profiles.length,
      };
      profiles = profiles.concat([created]);
      cb(null, created);
    }),
    rename: vi.fn((id: string, name: string, cb: Callback<void>) => {
      if (renameError) {
        cb(renameError);
        return;
      }
      profiles = profiles.map((profile) => profile.id === id ? { ...profile, name } : profile);
      cb(null);
    }),
    setDefault: vi.fn((id: string, cb: Callback<void>) => {
      if (setDefaultError) {
        cb(setDefaultError);
        return;
      }
      defaultId = id;
      cb(null);
    }),
    remove: vi.fn((id: string, cb: Callback<{ activeSwitched: boolean }>) => {
      if (removeError) {
        cb(removeError);
        return;
      }
      profiles = profiles.filter((profile) => profile.id !== id);
      if (activeId === id) activeId = defaultId || (profiles[0] ? profiles[0].id : '');
      cb(null, { activeSwitched: removeActiveSwitched });
    }),
  };
  panel = new ProfilePanel(actions, notify);
});

describe('ProfilePanel', () => {
  it('places the profile button immediately before the CUB profile action', () => {
    host.$('.head__actions').append('<div class="head__action selector open--profile"></div>');
    host.$('.head__actions').append('<div class="head__action hide full--screen"></div>');
    panel.mount();

    const children = host.$('.head__actions').nodes[0].children;
    expect(children).toHaveLength(3);
    expect(children[0].classes.has('lws-profile-btn')).toBe(true);
    expect(children[1].classes.has('open--profile')).toBe(true);
    expect(children[2].classes.has('full--screen')).toBe(true);
  });

  it('falls back to placing the button before the fullscreen action', () => {
    host.$('.head__actions').append('<div class="head__action hide full--screen"></div>');
    panel.mount();

    const children = host.$('.head__actions').nodes[0].children;
    expect(children).toHaveLength(2);
    expect(children[0].classes.has('lws-profile-btn')).toBe(true);
    expect(children[1].classes.has('full--screen')).toBe(true);
  });

  it('mounts one header button that opens the profiles panel', () => {
    panel.mount();
    panel.mount();

    expect(host.$('.head__actions .lws-profile-btn').length).toBe(1);
    expect(host.$('.lws-profile-btn').length).toBe(1);

    const opts = openPanel();
    expect(host.selectCalls).toHaveLength(1);
    expect(opts.title).toBe('Профили');
    expect(opts.items.map((item: any) => item.title)).toEqual([
      'Алексей', 'Мария', 'Добавить профиль', 'Управление профилями',
    ]);

    const active = opts.items[0];
    expect(active).toMatchObject({
      profileId: 'p1', type: 'profile', subtitle: 'Основной', selected: true,
      template: 'selectbox_icon',
    });
    expect(active.icon).toContain('#e74c3c');
    expect(active.icon).toContain('А');
    expect(active.icon).toContain('border-radius:50%');
    expect(active.icon).toContain('width:2.7em');
    expect(active.icon).toContain('height:2.7em');

    const other = opts.items[1];
    expect(other).toMatchObject({
      profileId: 'p2', type: 'profile', subtitle: '', selected: false,
      template: 'selectbox_icon',
    });
    expect(other.icon).toContain('#3498db');
    expect(other.icon).toContain('М');

    expect(opts.items[2]).toMatchObject({
      title: 'Добавить профиль', subtitle: 'Новый профиль в базе',
      template: 'selectbox_icon', type: 'add',
    });
    expect(opts.items[2].icon).toContain('lws-select-action');
    expect(opts.items[2].icon).toContain('width:2.7em');
    expect(opts.items[2].icon).toContain('<svg');
    expect(opts.items[3]).toMatchObject({
      title: 'Управление профилями', subtitle: 'Переименовать, удалить',
      template: 'selectbox_icon', type: 'manage',
    });
    expect(opts.items[3].icon).toContain('lws-select-action');
    expect(opts.items[3].icon).toContain('width:2.7em');
    expect(opts.items[3].icon).toContain('<svg');
    expect(typeof opts.onBack).toBe('function');
    expect(typeof opts.onSelect).toBe('function');
  });

  it('binds only hover:enter and ignores re-entrant open while the panel is open', () => {
    panel.mount();

    host.$('.lws-profile-btn').trigger('click');
    expect(host.selectCalls).toHaveLength(0);

    host.$('.lws-profile-btn').trigger('hover:enter');
    expect(host.selectCalls).toHaveLength(1);

    host.$('.lws-profile-btn').trigger('hover:enter');
    expect(host.selectCalls).toHaveLength(1);

    host.selectCalls[0].onBack();
    host.$('.lws-profile-btn').trigger('hover:enter');
    expect(host.selectCalls).toHaveLength(2);
  });

  it('reattaches the header button after header DOM reset and keeps refresh working', () => {
    panel.mount();
    const original = host.$('.lws-profile-btn');
    expect(host.$('.head__actions .lws-profile-btn').length).toBe(1);

    original.remove();
    expect(host.$('.head__actions .lws-profile-btn').length).toBe(0);

    panel.mount();
    const reattached = host.$('.head__actions .lws-profile-btn');
    expect(reattached.length).toBe(1);
    expect(reattached.nodes[0]).toBe(original.nodes[0]);

    activeId = 'p2';
    panel.refresh();
    expect(reattached.html()).toContain('#3498db');
    expect(reattached.attr('title')).toBe('Мария');

    reattached.trigger('hover:enter');
    expect(host.selectCalls).toHaveLength(1);
    host.selectCalls[0].onBack();

    host.$('.head__actions').empty();
    panel.mount();
    const afterEmpty = host.$('.head__actions .lws-profile-btn');
    expect(afterEmpty.length).toBe(1);
    expect(afterEmpty.nodes[0]).toBe(original.nodes[0]);

    afterEmpty.trigger('hover:enter');
    expect(host.selectCalls).toHaveLength(2);
  });

  it('reattaches and renders in a replacement header on refresh alone', () => {
    panel.mount();
    const open = vi.spyOn(panel, 'open');
    const replacement = host.$('<div class="head__actions"></div>');
    host.$('.head__actions').before(replacement).remove();
    expect(host.domHas('.lws-profile-btn')).toBe(false);
    activeId = 'p2';

    panel.refresh();
    panel.refresh();

    const button = replacement.find('.lws-profile-btn');
    expect(button.length).toBe(1);
    expect(host.$('.lws-profile-btn').length).toBe(1);
    expect(button.html()).toContain('>М</text>');
    expect(button.html()).toContain('#3498db');
    expect(button.attr('title')).toBe('Мария');
    button.trigger('hover:enter');
    expect(open).toHaveBeenCalledOnce();
  });

  it('falls back to the app header actions when Lampa.Head is unavailable', () => {
    const originalHead = host.Lampa.Head;
    host.Lampa.Head = {};
    try {
      panel.mount();
      expect(host.$('#app .head__actions .lws-profile-btn').length).toBe(1);
    } finally {
      host.Lampa.Head = originalHead;
    }
  });

  it('switches the active profile, closes the header and returns on back', () => {
    panel.mount();
    let opts = openPanel();
    opts.onSelect(opts.items[1]);

    expect(actions.switchActive).toHaveBeenCalledWith('p2');
    expect(activeId).toBe('p2');
    expect(host.controllerToggles).toEqual(['head']);
    expect(host.$('.lws-profile-btn').text()).toBe('М');
    expect(host.$('.lws-profile-btn').html()).toContain('#3498db');

    opts = openPanel();
    opts.onBack();
    expect(host.controllerToggles).toEqual(['head', 'head']);
  });

  it('notifies and reopens the panel when switching is blocked', () => {
    canSwitch = false;
    panel.mount();
    const opts = openPanel();
    opts.onSelect(opts.items[1]);

    expect(actions.switchActive).toHaveBeenCalledWith('p2');
    expect(notify).toHaveBeenCalledWith('Сначала закройте плеер');
    expect(host.controllerToggles).toEqual([]);
    expect(host.selectCalls).toHaveLength(2);
    expect(host.selectCalls[1].title).toBe('Профили');
  });

  it('creates a profile from the add input and reopens the panel', () => {
    panel.mount();
    let opts = openPanel();
    opts.onSelect(opts.items[2]);

    expect(host.inputCalls).toHaveLength(1);
    expect(host.inputCalls[0].opts).toEqual({
      title: 'Имя профиля', value: '', free: true, nosave: true, nomic: true, confirmOnly: true,
      onCancel: expect.any(Function),
    });

    host.inputCalls[0].callback('   Новый   ');

    expect(actions.create).toHaveBeenCalledWith('Новый', expect.any(Function));
    expect(profiles).toHaveLength(3);
    expect(host.selectCalls).toHaveLength(2);
    opts = host.selectCalls[1];
    expect(opts.title).toBe('Профили');
    expect(opts.items.map((item: any) => item.title)).toContain('Новый');
    expect(notify).not.toHaveBeenCalled();
  });

  it('ignores empty or cancelled input and accepts object values', () => {
    panel.mount();
    const opts = openPanel();
    opts.onSelect(opts.items[2]);
    const cb = host.inputCalls[0].callback;

    cb('   ');
    cb(null);
    cb({ cancel: true });
    expect(actions.create).not.toHaveBeenCalled();

    cb({ name: '  Через объект  ' });
    expect(actions.create).toHaveBeenCalledWith('Через объект', expect.any(Function));
    expect(profiles.map((profile) => profile.name)).toContain('Через объект');
    expect(host.selectCalls).toHaveLength(2);
  });

  it('notifies and reopens the panel when creation fails', () => {
    createError = { status: 500, message: 'Ошибка базы' };
    panel.mount();
    const opts = openPanel();
    opts.onSelect(opts.items[2]);
    host.inputCalls[0].callback('Новый');

    expect(actions.create).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Ошибка базы');
    expect(profiles).toHaveLength(2);
    expect(host.selectCalls).toHaveLength(2);
    expect(host.selectCalls[1].title).toBe('Профили');
    expect(host.selectCalls[1].items).toHaveLength(4);
  });

  it('reopens the profile menu when the add input is cancelled', () => {
    panel.mount();
    const opts = openPanel();
    opts.onSelect(opts.items[2]);
    host.inputCalls[0].opts.onCancel();

    expect(actions.create).not.toHaveBeenCalled();
    expect(host.selectCalls).toHaveLength(2);
    expect(host.selectCalls[1].title).toBe('Профили');
  });

  it('opens profile management and the profile action menu', () => {
    panel.mount();
    let opts = openPanel();
    opts.onSelect(opts.items[3]);

    expect(host.selectCalls).toHaveLength(2);
    opts = host.selectCalls[1];
    expect(opts.title).toBe('Управление профилями');
    expect(opts.items.map((item: any) => item.title)).toEqual(['Алексей', 'Мария']);
    expect(opts.items[0]).toMatchObject({
      profileId: 'p1', type: 'manage-profile', subtitle: 'Основной', template: 'selectbox_icon',
    });
    expect(opts.items[0].icon).toContain('#e74c3c');
    expect(opts.items[1]).toMatchObject({
      profileId: 'p2', type: 'manage-profile', subtitle: '',
    });

    opts.onSelect(opts.items[1]);
    opts = host.selectCalls[2];
    expect(opts.title).toBe('Профиль «Мария»');
    expect(opts.items.map((item: any) => item.title)).toEqual([
      'Переименовать', 'Сделать основным', 'Удалить', 'Назад',
    ]);
    expect(opts.items[0].action).toBe('rename');
    expect(opts.items[1].action).toBe('default');
    expect(opts.items[2]).toMatchObject({ action: 'delete', danger: true });
    expect(opts.items[3].action).toBe('back');

    opts.onSelect(opts.items[3]);
    expect(host.selectCalls[3].title).toBe('Управление профилями');

    host.selectCalls[3].onBack();
    expect(host.selectCalls[4].title).toBe('Профили');
  });

  it('renames the profile and returns to its menu', () => {
    let opts = openProfileMenu('p2');
    opts.onSelect(itemByAction(opts, 'rename'));

    expect(host.inputCalls).toHaveLength(1);
    expect(host.inputCalls[0].opts).toEqual({
      title: 'Имя профиля', value: 'Мария', free: true, nosave: true, nomic: true, confirmOnly: true,
      onCancel: expect.any(Function),
    });

    host.inputCalls[0].callback('  Маша  ');
    expect(actions.rename).toHaveBeenCalledWith('p2', 'Маша', expect.any(Function));
    expect(profiles[1].name).toBe('Маша');
    expect(host.selectCalls).toHaveLength(4);
    expect(host.selectCalls[3].title).toBe('Профиль «Маша»');
    expect(notify).not.toHaveBeenCalled();
  });

  it('ignores empty rename input and reports rename errors', () => {
    renameError = { status: 500, message: 'Ошибка переименования' };
    let opts = openProfileMenu('p2');
    opts.onSelect(itemByAction(opts, 'rename'));
    const cb = host.inputCalls[0].callback;

    cb('   ');
    expect(actions.rename).not.toHaveBeenCalled();
    expect(host.selectCalls).toHaveLength(4);
    expect(host.selectCalls[3].title).toBe('Профиль «Мария»');

    cb('Новое');
    expect(actions.rename).toHaveBeenCalledWith('p2', 'Новое', expect.any(Function));
    expect(notify).toHaveBeenCalledWith('Ошибка переименования');
    expect(profiles[1].name).toBe('Мария');
    expect(host.selectCalls).toHaveLength(5);
    expect(host.selectCalls[4].title).toBe('Профиль «Мария»');
  });

  it('returns to the profile menu when rename input is cancelled', () => {
    let opts = openProfileMenu('p2');
    opts.onSelect(itemByAction(opts, 'rename'));
    host.inputCalls[0].opts.onCancel();

    expect(actions.rename).not.toHaveBeenCalled();
    expect(host.selectCalls).toHaveLength(4);
    expect(host.selectCalls[3].title).toBe('Профиль «Мария»');
  });

  it('sets the default profile from the action menu', () => {
    const opts = openProfileMenu('p2');
    opts.onSelect(itemByAction(opts, 'default'));

    expect(actions.setDefault).toHaveBeenCalledWith('p2', expect.any(Function));
    expect(defaultId).toBe('p2');
    expect(host.selectCalls).toHaveLength(4);
    expect(host.selectCalls[3].title).toBe('Профиль «Мария»');
  });

  it('notifies when setting the default profile fails', () => {
    setDefaultError = { status: 500, message: 'Ошибка основного' };
    const opts = openProfileMenu('p2');
    opts.onSelect(itemByAction(opts, 'default'));

    expect(notify).toHaveBeenCalledWith('Ошибка основного');
    expect(defaultId).toBe('p1');
    expect(host.selectCalls).toHaveLength(3);
  });

  it('confirms deletion of a non-default profile and removes it', () => {
    const confirm = openDeleteConfirm();

    expect(confirm.title).toBe('Удалить профиль «Мария»?');
    expect(confirm.items).toHaveLength(2);
    expect(confirm.items[0]).toMatchObject({
      title: 'Удалить навсегда',
      subtitle: 'История профиля в базе будет удалена безвозвратно',
      danger: true,
      confirmDelete: true,
    });
    expect(confirm.items[1]).toMatchObject({ title: 'Отмена', cancel: true });
    expect(host.selectCalls).toHaveLength(4);
    expect(actions.remove).not.toHaveBeenCalled();

    const refreshSpy = vi.spyOn(panel, 'refresh');
    confirm.onSelect(confirm.items[0]);

    expect(actions.remove).toHaveBeenCalledWith('p2', expect.any(Function));
    expect(profiles.map((profile) => profile.id)).toEqual(['p1']);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(host.selectCalls).toHaveLength(5);
    expect(host.selectCalls[4].title).toBe('Управление профилями');
    expect(host.selectCalls[4].items.map((item: any) => item.title)).toEqual(['Алексей']);
    expect(notify).not.toHaveBeenCalled();
  });

  it('refreshes again when deleting the active profile switches profiles', () => {
    activeId = 'p2';
    removeActiveSwitched = true;
    const confirm = openDeleteConfirm();
    const refreshSpy = vi.spyOn(panel, 'refresh');

    confirm.onSelect(confirm.items[0]);

    expect(actions.remove).toHaveBeenCalledWith('p2', expect.any(Function));
    expect(refreshSpy).toHaveBeenCalledTimes(2);
  });

  it('does not delete when the confirmation is cancelled, dismissed or backed out', () => {
    const confirm = openDeleteConfirm();
    confirm.onSelect(confirm.items[1]);
    confirm.onSelect(null);
    confirm.onBack();

    expect(actions.remove).not.toHaveBeenCalled();
    expect(profiles).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
    expect(host.selectCalls).toHaveLength(5);
    expect(host.selectCalls[4].title).toBe('Профиль «Мария»');
  });

  it('forbids deleting the default profile without calling remove', () => {
    panel.mount();
    let opts = openPanel();
    opts.onSelect(itemByType(opts, 'manage'));
    opts = lastSelect();
    opts.onSelect(opts.items[0]);
    opts = lastSelect();
    opts.onSelect(itemByAction(opts, 'delete'));

    expect(notify).toHaveBeenCalledWith('Нельзя удалить основной профиль');
    expect(actions.remove).not.toHaveBeenCalled();
    expect(host.selectCalls).toHaveLength(3);
    expect(host.selectCalls[2].title).toBe('Профиль «Алексей»');
  });

  it('forbids deleting the only profile without calling remove', () => {
    profiles = [{ id: 'p2', name: 'Мария', avatar: 'a2', createdAt: 2 }];
    defaultId = null;
    activeId = 'p2';
    panel.mount();
    let opts = openPanel();
    opts.onSelect(itemByType(opts, 'manage'));
    opts = lastSelect();
    opts.onSelect(opts.items[0]);
    opts = lastSelect();
    opts.onSelect(itemByAction(opts, 'delete'));

    expect(notify).toHaveBeenCalledWith('Нельзя удалить единственный профиль');
    expect(actions.remove).not.toHaveBeenCalled();
    expect(host.selectCalls).toHaveLength(3);
  });

  it('notifies and keeps the management screen when deletion fails', () => {
    removeError = { status: 500, message: 'Ошибка удаления' };
    const confirm = openDeleteConfirm();

    confirm.onSelect(confirm.items[0]);

    expect(actions.remove).toHaveBeenCalledWith('p2', expect.any(Function));
    expect(notify).toHaveBeenCalledWith('Ошибка удаления');
    expect(profiles).toHaveLength(2);
    expect(host.selectCalls).toHaveLength(4);
  });

  it('renders the active profile initial and color in the header button', () => {
    panel.mount();
    const btn = host.$('.lws-profile-btn');
    expect(btn.text()).toBe('А');
    expect(btn.html()).toContain('А');
    expect(btn.html()).toContain('#e74c3c');
    expect(btn.attr('title')).toBe('Алексей');

    activeId = 'p2';
    panel.refresh();
    expect(btn.text()).toBe('М');
    expect(btn.html()).toContain('М');
    expect(btn.html()).toContain('#3498db');
    expect(btn.html()).not.toContain('#e74c3c');
    expect(btn.attr('title')).toBe('Мария');
  });

  it('maps avatar suffixes to colors and falls back for unknown avatars', () => {
    panel.mount();
    const cases: Array<[string, string]> = [
      ['a1', '#e74c3c'],
      ['a2', '#3498db'],
      ['a3', '#2ecc71'],
      ['a4', '#f39c12'],
      ['a5', '#9b59b6'],
      ['a6', '#1abc9c'],
      ['other', '#607d8b'],
    ];
    for (let index = 0; index < cases.length; index++) {
      profiles = [{ id: 'p1', name: 'Евгений', avatar: cases[index][0], createdAt: 1 }];
      panel.refresh();
      expect(host.$('.lws-profile-btn').html()).toContain(cases[index][1]);
    }

    profiles = [{ id: 'p1', name: '', avatar: 'zzz', createdAt: 1 }];
    panel.refresh();
    const btn = host.$('.lws-profile-btn');
    expect(btn.html()).toContain('#607d8b');
    expect(btn.text()).toBe('?');
  });
});
