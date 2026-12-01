export function updateNavigation(catalog) {
  const link = document.getElementById('routing-link');
  if (!link) return;
  link.hidden = !catalog.routing;
  const restricted = catalog.routing?.accessible === false;
  link.title = restricted ? 'Private routing workspace: this connection needs access.' : 'Create and review bushbash routes';
  const label = link.querySelector('.access-label');
  if (label) label.hidden = !restricted;
}

if (document.querySelector('[data-load-navigation]')) {
  fetch('/api/providers').then(response => {
    if (!response.ok) throw new Error('Navigation unavailable');
    return response.json();
  }).then(updateNavigation).catch(() => { /* Keep the ordinary links usable if the catalogue is unavailable. */ });
}
