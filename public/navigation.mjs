import './account-nav.mjs';
import {attachNavigationShortcuts} from './map-navigation.mjs';

export function updateNavigation(catalog) {
  const link = document.getElementById('routing-link');
  if (!link) return;
  link.hidden = !catalog.routing;
}

if (document.querySelector('[data-load-navigation]')) {
  attachNavigationShortcuts();
  fetch('/api/providers').then(response => {
    if (!response.ok) throw new Error('Navigation unavailable');
    return response.json();
  }).then(updateNavigation).catch(() => { /* Keep the ordinary links usable if the catalogue is unavailable. */ });
}
