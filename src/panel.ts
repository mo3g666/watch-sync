import type { ProfileActions } from './sync';
import { t } from './i18n';
import type { Callback, Profile } from './types';
import { placeProfileButton } from './headUi';

export type { ProfileActions };

const AVATAR_COLORS: Record<string, string> = {
  a1: '#e74c3c',
  a2: '#3498db',
  a3: '#2ecc71',
  a4: '#f39c12',
  a5: '#9b59b6',
  a6: '#1abc9c',
};

const FALLBACK_COLOR = '#607d8b';

function avatarColor(profile: Profile | null): string {
  const avatar = profile && typeof profile.avatar === 'string'
    ? profile.avatar.replace(/^\s+|\s+$/g, '') : '';
  const match = /(a[1-6])$/.exec(avatar);
  const key = match ? match[1] : '';
  return AVATAR_COLORS[key] || FALLBACK_COLOR;
}

function profileInitial(profile: Profile | null): string {
  const name = profile && typeof profile.name === 'string'
    ? profile.name.replace(/^\s+/, '') : '';
  if (!name) return '?';
  return name.charAt(0).toUpperCase();
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function avatarHtml(profile: Profile): string {
  const style = 'display:inline-flex;align-items:center;justify-content:center;'
    + 'width:2.7em;height:2.7em;border-radius:50%;flex-shrink:0;'
    + 'background:' + avatarColor(profile) + ';color:#ffffff;'
    + 'font-weight:700;line-height:1;';
  return '<span class="lws-select-avatar" style="' + style + '">'
    + escapeHtml(profileInitial(profile)) + '</span>';
}

function buttonHtml(profile: Profile | null): string {
  return '<svg class="lws-profile-avatar" width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">'
    + '<circle cx="13" cy="13" r="13" fill="' + avatarColor(profile) + '"></circle>'
    + '<text x="13" y="17" text-anchor="middle" fill="#ffffff" font-size="12">'
    + escapeHtml(profileInitial(profile)) + '</text></svg>';
}

function actionIconHtml(kind: 'add' | 'manage'): string {
  const style = 'display:inline-flex;align-items:center;justify-content:center;'
    + 'width:2.7em;height:2.7em;border-radius:50%;flex-shrink:0;'
    + 'background:rgba(255,255,255,0.14);color:#ffffff;';
  const svgStyle = 'width:1.4em;height:1.4em;';
  const svg = kind === 'add'
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" style="' + svgStyle + '"><path d="M12 5v14M5 12h14"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="' + svgStyle + '"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
  return '<span class="lws-select-action" style="' + style + '">' + svg + '</span>';
}

function normalizeName(value: any): string {
  if (value === null || value === undefined || value === false) return '';
  let raw: any = value;
  if (typeof raw === 'object') {
    if (raw.cancel) return '';
    if (typeof raw.name === 'string') raw = raw.name;
    else if (typeof raw.title === 'string') raw = raw.title;
    else if (typeof raw.value === 'string') raw = raw.value;
    else return '';
  }
  if (typeof raw !== 'string') return '';
  return raw.replace(/^\s+|\s+$/g, '');
}

function errorMessage(err: any, fallback: string): string {
  return err && typeof err.message === 'string' && err.message ? err.message : fallback;
}

export class ProfilePanel {
  private button: any = null;
  private boundNode: any = null;
  private panelOpen = false;
  private readonly onEnter = (): void => { this.open(); };

  constructor(private readonly actions: ProfileActions, private readonly notify: (msg: string) => void) {}

  mount(): void {
    if (typeof $ === 'undefined' || !$) return;

    const live = $('.lws-profile-btn');
    const hasLive = !!(live && live.length);

    if (this.button && this.isConnected(this.button) && hasLive) return;

    if (hasLive) {
      this.button = live.first();
      this.bindEvents();
      this.renderButton();
      placeProfileButton(this.button);
      return;
    }

    // No live button in the document: reuse the tracked node when present so
    // its handlers survive header re-renders, otherwise create a fresh one.
    if (!this.button) {
      this.button = $('<div class="head__action selector lws-profile-btn"></div>');
    }
    this.bindEvents();
    this.renderButton();

    const head = typeof Lampa !== 'undefined' && Lampa && Lampa.Head
      && typeof Lampa.Head.render === 'function' ? Lampa.Head.render() : $('body');
    let container = head && typeof head.find === 'function' ? head.find('.head__actions') : null;
    if (!container || !container.length) container = $('#app .head__actions');
    if (container && container.length) {
      container.append(this.button);
      placeProfileButton(this.button);
      return;
    }
    const body = $('body');
    if (body && body.length) body.append(this.button);
    placeProfileButton(this.button);
  }

  private isConnected(element: any): boolean {
    if (!element || !element.length || typeof $ === 'undefined' || !$) return false;
    const live = $('.lws-profile-btn');
    for (let index = 0; index < live.length; index += 1) {
      if (live[index] === element[0]) return true;
    }
    return false;
  }

  refresh(): void {
    if (!this.isConnected(this.button)) {
      this.mount();
      return;
    }
    this.renderButton();
  }

  private renderButton(): void {
    if (!this.button) return;
    const profiles = this.actions.getProfiles() || [];
    const activeId = this.actions.getActiveId();
    let active: Profile | null = null;
    for (let index = 0; index < profiles.length; index += 1) {
      if (profiles[index].id === activeId) {
        active = profiles[index];
        break;
      }
    }
    if (typeof this.button.html === 'function') this.button.html(buttonHtml(active));
    if (typeof this.button.attr === 'function') {
      this.button.attr('title', active ? active.name : t('panel.profilesTitle'));
    }
  }

  open(): void {
    if (this.panelOpen) return;
    const self = this;
    const profiles = this.actions.getProfiles() || [];
    const defaultId = this.actions.getDefaultId();
    const activeId = this.actions.getActiveId();
    const items: any[] = [];

    for (let index = 0; index < profiles.length; index += 1) {
      const profile = profiles[index];
      items.push({
        title: profile.name,
        subtitle: profile.id === defaultId ? t('profiles.defaultName') : '',
        selected: profile.id === activeId,
        template: 'selectbox_icon',
        icon: avatarHtml(profile),
        profileId: profile.id,
        type: 'profile',
      });
    }

    items.push({
      title: t('panel.addTitle'),
      subtitle: t('panel.addSubtitle'),
      template: 'selectbox_icon',
      icon: actionIconHtml('add'),
      type: 'add',
    });
    items.push({
      title: t('panel.manageTitle'),
      subtitle: t('panel.manageSubtitle'),
      template: 'selectbox_icon',
      icon: actionIconHtml('manage'),
      type: 'manage',
    });

    const shown = this.showSelect({
      title: t('panel.profilesTitle'),
      items: items,
      onBack: function () {
        self.panelOpen = false;
        self.toggleHead();
      },
      onSelect: function (item: any) {
        self.panelOpen = false;
        if (!item) return;
        if (item.type === 'profile') {
          const ok = self.actions.switchActive(item.profileId);
          if (!ok) {
            self.notify(t('panel.playerOpen'));
            self.open();
          } else {
            self.refresh();
            self.toggleHead();
          }
        } else if (item.type === 'add') {
          self.addFlow();
        } else if (item.type === 'manage') {
          self.manageFlow();
        }
      },
    });
    if (shown) this.panelOpen = true;
  }

  private addFlow(): void {
    const self = this;
    this.inputEdit({
      title: t('panel.nameTitle'),
      value: '',
      free: true,
      nosave: true,
      nomic: true,
      confirmOnly: true,
      onCancel: function () {
        self.open();
      },
    }, function (value: any) {
      const name = normalizeName(value);
      if (!name) {
        self.open();
        return;
      }
      self.actions.create(name, function (err, _profile) {
        if (err) {
          self.notify(errorMessage(err, t('panel.createError')));
          self.open();
          return;
        }
        self.refresh();
        self.open();
      });
    });
  }

  private manageFlow(): void {
    const self = this;
    const profiles = this.actions.getProfiles() || [];
    const defaultId = this.actions.getDefaultId();
    const items: any[] = [];
    for (let index = 0; index < profiles.length; index += 1) {
      const profile = profiles[index];
      items.push({
        title: profile.name,
        subtitle: profile.id === defaultId ? t('profiles.defaultName') : '',
        template: 'selectbox_icon',
        icon: avatarHtml(profile),
        profileId: profile.id,
        type: 'manage-profile',
      });
    }
    this.showSelect({
      title: t('panel.manageTitle'),
      items: items,
      onBack: function () {
        self.open();
      },
      onSelect: function (item: any) {
        if (!item) return;
        self.profileMenu(item.profileId);
      },
    });
  }

  private profileMenu(id: string): void {
    const self = this;
    const profile = this.findProfile(id);
    if (!profile) {
      this.notify(t('profiles.notFound'));
      return;
    }
    const target = profile;
    this.showSelect({
      title: t('panel.profileTitle', { name: target.name }),
      items: [
        { title: t('panel.rename'), action: 'rename' },
        { title: t('panel.makeDefault'), action: 'default' },
        { title: t('panel.delete'), action: 'delete', danger: true },
        { title: t('panel.back'), action: 'back' },
      ],
      onBack: function () {
        self.manageFlow();
      },
      onSelect: function (item: any) {
        if (!item) return;
        if (item.action === 'rename') {
          self.renameFlow(id, target.name);
        } else if (item.action === 'default') {
          self.actions.setDefault(id, function (err) {
            if (err) {
              self.notify(errorMessage(err, t('common.error')));
              return;
            }
            self.refresh();
            self.profileMenu(id);
          });
        } else if (item.action === 'delete') {
          self.deleteFlow(id);
        } else if (item.action === 'back') {
          self.manageFlow();
        }
      },
    });
  }

  private renameFlow(id: string, name: string): void {
    const self = this;
    this.inputEdit({
      title: t('panel.nameTitle'),
      value: name,
      free: true,
      nosave: true,
      nomic: true,
      confirmOnly: true,
      onCancel: function () {
        self.profileMenu(id);
      },
    }, function (value: any) {
      const next = normalizeName(value);
      if (!next) {
        self.profileMenu(id);
        return;
      }
      self.actions.rename(id, next, function (err) {
        if (err) {
          self.notify(errorMessage(err, t('common.error')));
          self.profileMenu(id);
          return;
        }
        self.refresh();
        self.profileMenu(id);
      });
    });
  }

  private deleteFlow(id: string): void {
    const self = this;
    const profiles = this.actions.getProfiles() || [];
    const profile = this.findProfile(id);
    if (!profile) return;
    const target = profile;
    const defaultId = this.actions.getDefaultId();
    if (id === defaultId) {
      this.notify(t('profiles.cannotDeleteDefault'));
      return;
    }
    if (profiles.length <= 1) {
      this.notify(t('profiles.cannotDeleteLast'));
      return;
    }
    this.showSelect({
      title: t('panel.deleteTitle', { name: target.name }),
      items: [
        {
          title: t('panel.deleteConfirm'),
          subtitle: t('panel.deleteDesc'),
          danger: true,
          confirmDelete: true,
        },
        { title: t('panel.cancel'), cancel: true },
      ],
      onBack: function () {
        self.profileMenu(id);
      },
      onSelect: function (item: any) {
        if (!item || !item.confirmDelete) return;
        self.actions.remove(id, function (err, result) {
          if (err) {
            self.notify(errorMessage(err, t('panel.deleteError')));
            return;
          }
          self.refresh();
          self.manageFlow();
          if (result && result.activeSwitched) self.refresh();
        });
      },
    });
  }

  private findProfile(id: string): Profile | null {
    const profiles = this.actions.getProfiles() || [];
    for (let index = 0; index < profiles.length; index += 1) {
      if (profiles[index].id === id) return profiles[index];
    }
    return null;
  }

  private bindEvents(): void {
    if (!this.button || typeof this.button.on !== 'function') return;
    const node = this.button[0] || this.button;
    if (typeof this.button.off === 'function') {
      // Reusing a removed node must also work if the host discarded its events.
      this.button.off('hover:enter', this.onEnter);
    } else if (this.boundNode === node) {
      return;
    }
    this.boundNode = node;
    this.button.on('hover:enter', this.onEnter);
  }

  private toggleHead(): void {
    if (typeof Lampa !== 'undefined' && Lampa && Lampa.Controller
      && typeof Lampa.Controller.toggle === 'function') {
      Lampa.Controller.toggle('head');
    }
  }

  private showSelect(opts: any): boolean {
    if (typeof Lampa !== 'undefined' && Lampa && Lampa.Select
      && typeof Lampa.Select.show === 'function') {
      Lampa.Select.show(opts);
      return true;
    }
    return false;
  }

  private inputEdit(opts: any, callback: Callback<any>): void {
    if (typeof Lampa !== 'undefined' && Lampa && Lampa.Input
      && typeof Lampa.Input.edit === 'function') {
      Lampa.Input.edit(opts, callback);
    }
  }
}
