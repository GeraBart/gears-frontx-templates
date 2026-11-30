import { SessionFixtures } from '../scripts/load-matrix/SessionFixtures.mjs';
import {
  BLANK_HOME_EXTENSION_ID,
  CURRENT_THEME_EXTENSION_ID,
  HELLO_WORLD_EXTENSION_ID,
  PROFILE_EXTENSION_ID,
  UIKIT_ELEMENTS_EXTENSION_ID,
  WIDGETS_HOST_EXTENSION_ID,
} from './extensionIds.mjs';

/**
 * The session screens, in order, with the route each is served on. The
 * default screen (Hello World) is the one the new shell mounts at boot, so
 * no five-extension session includes it. The sequential ids and the
 * parallel-startup routes both derive from this one list.
 */
const SESSION_SCREENS = [
  { id: HELLO_WORLD_EXTENSION_ID, label: 'Hello World', route: '/hello-world' },
  { id: PROFILE_EXTENSION_ID, label: 'Profile', route: '/profile' },
  { id: CURRENT_THEME_EXTENSION_ID, label: 'Current Theme', route: '/current-theme' },
  { id: UIKIT_ELEMENTS_EXTENSION_ID, label: 'UIKit Elements', route: '/uikit-elements' },
  { id: BLANK_HOME_EXTENSION_ID, label: 'Blank Home', route: '/blank-home' },
  { id: WIDGETS_HOST_EXTENSION_ID, label: 'Widgets Host', route: '/widgets-host' },
];

export const SESSION_FIXTURES = new SessionFixtures({
  extensions: SESSION_SCREENS.map(({ id, label }) => ({ id, label, kind: 'visual' as const, domain: 'screen' })),
  singleExtensionId: BLANK_HOME_EXTENSION_ID,
  defaultExtensionId: HELLO_WORLD_EXTENSION_ID,
});

export const PARALLEL_STARTUP_ROUTES = SESSION_FIXTURES.select('shell+5-parallel-startup').map(
  ({ id }) => SESSION_SCREENS.find((screen) => screen.id === id)!.route,
);
