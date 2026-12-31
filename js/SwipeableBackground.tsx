import * as React from "react";
import * as PropTypes from 'prop-types';
import {animated, useSpring} from "@react-spring/web";
import {useDrag} from "@use-gesture/react";

const {
  useMemo,
  useRef,
  useState,
} = React;

interface SwipeableBackgroundParams {
  initiallyOn: boolean;
  onChange: (x: boolean) => void;
  children: any;
  inline?: boolean;
}

const MAX_OPACITY = .4;
const MAX_DISTANCE_PIXELS = 150;

export function SwipeableBackground({
  initiallyOn,
  onChange,
  children,
  inline,
}: SwipeableBackgroundParams): React.ReactElement {
  const angle = useMemo(() => Math.trunc(Math.random() * 360), []);
  const color = (ratio: number) => {
    const color1 = `rgba(140, 219, 250, ${ratio})`;
    const color2 = `rgba(213, 170, 255, ${ratio})`;
    return {
      background: `linear-gradient(${angle}deg, ${color1}, ${color2})`,
    };
  };
  const [styles, api] = useSpring(() => color(initiallyOn ? MAX_OPACITY : 0));
  const [isOn, setIsOn] = useState(initiallyOn);
  const [isAnimating, setIsAnimating] = useState(initiallyOn);
  const isDraggingRef = useRef(false);
  const setBackground = (ratio: number) => api.start(color(ratio));

  const bind = useDrag(({offset, lastOffset, last}) => {
    let offsetX = lastOffset[0] - offset[0];
    if (isOn) {
      // If we're already highlighted, "recenter" as if we were starting the current swipe after
      // already performing a swipe in the "on" direction.
      offsetX += MAX_DISTANCE_PIXELS;
    }
    const ratio = Math.min((offsetX / MAX_DISTANCE_PIXELS) * MAX_OPACITY, MAX_OPACITY);
    const opacity = Math.max(ratio, 0);
    if (last) {
      isDraggingRef.current = false;
      const didChange = (isOn && ratio < 0) || (!isOn && ratio === MAX_OPACITY);
      const newState = didChange ? !isOn : isOn;
      const animations = setBackground(newState ? MAX_OPACITY : 0);
      if (!newState) {
        Promise.all(animations).then(results => {
          if (!isDraggingRef.current && results.every(result => result.finished)) {
            setIsAnimating(false);
          }
        });
      }
      setIsOn(newState);
      if (didChange) {
        onChange(newState);
      }
    } else {
      isDraggingRef.current = true;
      if (!isAnimating) {
        setIsAnimating(true);
      }
      setBackground(opacity);
    }
  }, {
    // This effectively disables the feature on Desktop, which is probably fine as the X icon still
    // exists. We could get fancy by trying to detect the type of browser and set this value
    // accordingly... though not sure it's worth the complexity.
    pointer: {touch: true},
  });

  const isActive = isOn || isAnimating;
  const className = isActive
    ? "animateSwipeableBackground is-active"
    : "animateSwipeableBackground";
  const ElementType = inline ? animated.span : animated.div;
  return (
    // eslint-disable-next-line react/jsx-props-no-spreading
    <ElementType {...bind()} style={isActive ? styles : undefined} className={className}>
      {children}
    </ElementType>
  );
}
SwipeableBackground.propTypes = {
  children: PropTypes.object.isRequired,
  initiallyOn: PropTypes.bool.isRequired,
  onChange: PropTypes.func.isRequired,
  inline: PropTypes.bool,
};


interface SwipeableParams {
  onSwiped: () => void;
  children: any;
}

export function Swipeable({children, onSwiped}: SwipeableParams): React.ReactElement {
  const [{x}, api] = useSpring(() => ({x: 0}));
  const bind = useDrag(({offset: [newX], cancel, last, canceled}) => {
    api.start({x: newX});
    if (Math.abs(newX) > 150 && last && !canceled) {
      onSwiped();
      cancel();
    } else if (last) {
      api.start({x: 0});
    }
  }, {
    // This effectively disables the feature on Desktop, which is probably fine as the X icon still
    // exists. We could get fancy by trying to detect the type of browser and set this value
    // accordingly... though not sure it's worth the complexity.
    pointer: {touch: true},
  });
  return (
    // eslint-disable-next-line react/jsx-props-no-spreading
    <animated.div {...bind()} style={{x}}>
      {children}
    </animated.div>
  );
}
Swipeable.propTypes = {
  children: PropTypes.object.isRequired,
  onSwiped: PropTypes.func.isRequired,
};
