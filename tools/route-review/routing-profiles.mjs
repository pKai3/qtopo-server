import { routingSettings } from './routing-config.mjs';

export const PROFILE_STORAGE_KEY = 'qtopo-routing-profiles-v1';
export const MAX_PROFILES = 100;
export const PROFILE_EXPORT_TYPE = 'qtopo-routing-profiles';
const nameKey = name => name.trim().toLowerCase();
const importedName = (name, number=1) => {
  const suffix = ` (imported${number > 1 ? ` ${number}` : ''})`;
  return name.slice(0, 80 - suffix.length) + suffix;
};

export function validateRoutingProfiles(value = []) {
  if (!Array.isArray(value) || value.length > MAX_PROFILES) throw new Error(`Keep at most ${MAX_PROFILES} routing profiles`);
  const ids = new Set();
  return value.map(profile => {
    if (!profile || typeof profile.id !== 'string' || !profile.id || profile.id.length > 100 || ids.has(profile.id)
      || typeof profile.name !== 'string' || !profile.name.trim() || profile.name.trim().length > 80 || !profile.settings) {
      throw new Error('Invalid saved routing profile');
    }
    ids.add(profile.id);
    return {id:profile.id, name:profile.name.trim(), settings:routingSettings(profile.settings)};
  });
}

// Every save is a snapshot. Subsequent slider edits cannot mutate a preset.
export function saveRoutingProfile(profiles, {id, name, settings}) {
  const output = validateRoutingProfiles(profiles);
  const [profile] = validateRoutingProfiles([{id, name, settings}]);
  if (output.some(p => p.id !== id && nameKey(p.name) === nameKey(profile.name))) {
    throw new Error('That profile name is already saved. Choose it and Update, or use another name.');
  }
  const index = output.findIndex(p => p.id === id);
  if (index < 0) output.push(profile); else output[index] = profile;
  return validateRoutingProfiles(output);
}

export function mergeRoutingProfiles(current, incoming, newId) {
  const output = validateRoutingProfiles(current);
  for (const profile of validateRoutingProfiles(incoming)) {
    const importedNames = new Set(Array.from({length:MAX_PROFILES}, (_,i) => importedName(profile.name, i + 1)));
    const sameSettings = p => JSON.stringify(p.settings) === JSON.stringify(profile.settings);
    // A repeated import must not create another copy of a previous conflict.
    if (output.some(p => sameSettings(p) && (p.name === profile.name || importedNames.has(p.name)))) continue;
    let {id, name} = profile;
    if (output.some(p => p.id === id)) id = newId();
    if (output.some(p => nameKey(p.name) === nameKey(name))) {
      name = importedName(profile.name);
      let number = 2;
      while (output.some(p => nameKey(p.name) === nameKey(name))) name = importedName(profile.name,number++);
    }
    output.push({...profile, id, name});
  }
  return validateRoutingProfiles(output);
}

export function routingProfileExport(profiles) {
  return {type:PROFILE_EXPORT_TYPE, version:1, profiles:validateRoutingProfiles(profiles)};
}

export function readRoutingProfileExport(value) {
  if (value?.type !== PROFILE_EXPORT_TYPE || value.version !== 1 || !Array.isArray(value.profiles)) throw new Error('Unsupported routing profile file');
  return validateRoutingProfiles(value.profiles);
}
