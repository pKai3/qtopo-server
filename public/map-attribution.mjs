// MapLibre's compact control starts expanded, even when its style loads later.
// Mark it compact immediately so subsequent source updates preserve the user's choice.
export function collapsedAttributionControl(AttributionControl) {
  class CollapsedAttributionControl extends AttributionControl {
    onAdd(map) {
      const element = super.onAdd(map);
      element.classList.add('maplibregl-compact','qtopo-attribution');
      element.classList.remove('maplibregl-compact-show');
      element.removeAttribute('open');
      return element;
    }
  }
  return new CollapsedAttributionControl({compact:true});
}
