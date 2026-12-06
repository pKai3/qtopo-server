// MapLibre's compact control starts expanded, even when its style loads later.
// Mark it compact immediately so subsequent source updates preserve the user's choice.
export function collapsedAttributionControl(AttributionControl,{onTour}={}) {
  class CollapsedAttributionControl extends AttributionControl {
    onAdd(map) {
      const element = super.onAdd(map);
      element.classList.add('maplibregl-compact','qtopo-attribution');
      element.classList.remove('maplibregl-compact-show');
      element.removeAttribute('open');
      if(onTour){
        const credits=element.querySelector('.maplibregl-ctrl-attrib-inner');
        const summary=element.querySelector('summary');
        const doc=element.ownerDocument;
        const panel=doc.createElement('div'),button=doc.createElement('button');
        panel.className='qtopo-map-info-panel';
        button.type='button';button.className='qtopo-map-info-tour';button.textContent='Replay controls tour';
        button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls','routing-help');
        button.addEventListener('click',onTour);
        if(summary){summary.title='Map information and controls';summary.setAttribute('aria-label',summary.title);}
        element.classList.add('qtopo-attribution-with-tour');
        // MapLibre refreshes the credits' children as sources change. Keep the
        // Tour action alongside that element so updates cannot remove it.
        panel.append(button,credits);element.append(panel);
      }
      return element;
    }
  }
  return new CollapsedAttributionControl({compact:true});
}
