import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * True while the user has asked the OS to reduce motion; follows changes live.
 *
 * Moved out of `spinner.tsx` (feature 051) so the looping video decides the same thing the same way:
 * the spinner slows down under this setting and a video stops moving, and both ask here.
 */
export function useReduceMotion(): boolean {
    const [reduce, setReduce] = useState(false);
    useEffect(() => {
        let alive = true;
        AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (alive) setReduce(on); }).catch(() => undefined);
        const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
        return () => { alive = false; subscription.remove(); };
    }, []);
    return reduce;
}
