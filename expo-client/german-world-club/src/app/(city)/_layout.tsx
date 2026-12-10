import { Stack } from 'expo-router';

/**
 * Feature 050: approved and profiled, but no city yet. One screen, like `(profiling)`: the
 * screen manages its own two steps (the list, then the confirmation) rather than one route per
 * step, so there is nothing to go "back" to and nothing to navigate out into. The header is
 * hidden and the swipe-back gesture is off; the root guard removes this group the moment the
 * session leaves the `city` state, which is the only way out besides signing out.
 */
export default function CityLayout() {
  return (
    <Stack screenOptions={{ headerBackVisible: false, gestureEnabled: false, headerShown: false }}>
      <Stack.Screen name="index" />
    </Stack>
  );
}
