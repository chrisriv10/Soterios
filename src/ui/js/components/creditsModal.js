'use strict';

(function exposeCreditsModal(root, factory) {
  const component = factory();
  if (typeof module === 'object' && module.exports) module.exports = component;
  if (root) root.SoteriosCreditsModal = component;
})(typeof window !== 'undefined' ? window : globalThis, () => {
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function renderMarkup(data, t) {
    const tr = (key) => escapeHtml(t(key));
    const profileLink = (username, targetUrl, label) => {
      const url = targetUrl || `https://github.com/${encodeURIComponent(username)}`;
      return `<a class="credits-profile-link" href="${escapeHtml(url)}" data-credits-external="${escapeHtml(url)}" rel="noopener noreferrer">${escapeHtml(label || `@${username}`)} <span aria-hidden="true">↗</span></a>`;
    };
    const contributors = [...data.contributors].sort((left, right) => (
      (left.name || left.usernames[0]).localeCompare(right.name || right.usernames[0], 'en', { sensitivity: 'base' })
    ));

    return `<div class="pi-modal-backdrop credits-backdrop" data-credits-backdrop>
      <section class="pi-modal credits-modal" role="dialog" aria-modal="true" aria-labelledby="creditsModalTitle">
        <header class="credits-modal-header">
          <div><h2 id="creditsModalTitle">${tr('settings.credits.title')}</h2><p>${tr('settings.credits.description')}</p></div>
          <button class="credits-close" type="button" data-credits-close aria-label="${tr('settings.credits.close')}"><span aria-hidden="true">×</span></button>
        </header>
        <div class="credits-modal-content">
          <section class="credits-section" aria-labelledby="creditsCreatorTitle">
            <h3 id="creditsCreatorTitle">${tr('settings.credits.creator')}</h3>
            <div class="credits-person credits-creator">
              <span class="credits-avatar" aria-hidden="true">CR</span>
              <div class="credits-person-copy"><strong>${escapeHtml(data.creator.name)}</strong><span>${tr(data.creator.roleKey)}</span></div>
              ${profileLink(data.creator.profileUrl.split('/').filter(Boolean).pop(), data.creator.profileUrl)}
            </div>
          </section>
          <section class="credits-section" aria-labelledby="creditsCommunityTitle">
            <div class="credits-section-heading"><h3 id="creditsCommunityTitle">${tr('settings.credits.community')}</h3><a class="credits-text-link" href="${escapeHtml(data.contributorHistoryUrl)}" data-credits-external="${escapeHtml(data.contributorHistoryUrl)}" rel="noopener noreferrer">${tr('settings.credits.history')} <span aria-hidden="true">↗</span></a></div>
            <ul class="credits-contributor-list">${contributors.map((contributor) => {
              const name = contributor.name || contributor.usernames.map((username) => `@${username}`).join(' · ');
              const links = contributor.usernames.map((username) => profileLink(
                username,
                contributor.profileUrl,
                contributor.profileLabelKey ? t(contributor.profileLabelKey) : undefined
              )).join('<span class="credits-link-separator" aria-hidden="true">·</span>');
              const initials = (contributor.name || contributor.usernames[0]).split(/[\s-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
              return `<li class="credits-person"><span class="credits-avatar" aria-hidden="true">${escapeHtml(initials)}</span><div class="credits-person-copy"><strong>${escapeHtml(name)}</strong><span>${tr(contributor.contributionKey)}</span></div><div class="credits-profile-links">${links}</div></li>`;
            }).join('')}</ul>
          </section>
          <section class="credits-section" aria-labelledby="creditsOpenSourceTitle">
            <h3 id="creditsOpenSourceTitle">${tr('settings.credits.acknowledgments')}</h3>
            <ul class="credits-project-list">${data.projects.map((project) => `<li><strong>${escapeHtml(project.name)}</strong><span>${tr(project.descriptionKey)}</span></li>`).join('')}</ul>
            <div class="credits-notice-links">
              <a class="credits-text-link" href="${escapeHtml(data.thirdPartyNoticesUrl)}" data-credits-external="${escapeHtml(data.thirdPartyNoticesUrl)}" rel="noopener noreferrer">${tr('settings.credits.notices')} <span aria-hidden="true">↗</span></a>
              <a class="credits-text-link" href="${escapeHtml(data.licenseUrl)}" data-credits-external="${escapeHtml(data.licenseUrl)}" rel="noopener noreferrer">${tr('settings.credits.license')} <span aria-hidden="true">↗</span></a>
            </div>
          </section>
          <p class="credits-modal-status" data-credits-status role="status" aria-live="polite"></p>
        </div>
      </section>
    </div>`;
  }

  function open({ document: documentRef = document, data = window.SoteriosCredits, t, openExternal, trigger }) {
    if (!documentRef || !data || typeof t !== 'function' || typeof openExternal !== 'function') return null;
    const backdrop = documentRef.createElement('div');
    backdrop.innerHTML = renderMarkup(data, t);
    const overlay = backdrop.firstElementChild;
    if (!overlay) return null;
    documentRef.body.appendChild(overlay);
    const dialog = overlay.querySelector('[role="dialog"]');
    const closeButton = overlay.querySelector('[data-credits-close]');
    const getFocusable = () => [...dialog.querySelectorAll('button:not([disabled]), a[href]')];
    let closed = false;

    const close = () => {
      if (closed) return;
      closed = true;
      documentRef.removeEventListener('keydown', onKeyDown);
      overlay.remove();
      if (trigger && typeof trigger.focus === 'function') trigger.focus();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && documentRef.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && documentRef.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    closeButton.addEventListener('click', close);
    overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
    overlay.querySelectorAll('[data-credits-external]').forEach((link) => {
      link.addEventListener('click', async (event) => {
        event.preventDefault();
        try {
          const result = await openExternal(link.dataset.creditsExternal);
          if (result && result.success === true) return;
        } catch (_) {}
        overlay.querySelector('[data-credits-status]').textContent = t('settings.credits.openError');
      });
    });
    documentRef.addEventListener('keydown', onKeyDown);
    closeButton.focus();
    return { close, element: overlay };
  }

  return Object.freeze({ open, renderMarkup });
});
