import { dailyMode, readOnlyView } from './read-only-view';
import { nativeAndroid } from './native-device';

export const dataManagementEnabled = () => !dailyMode && !readOnlyView && !nativeAndroid();
