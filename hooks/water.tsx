import type { ClientModule } from 'claude-code'

type Props = {
  level: number
  name: string
  textLeft: number
  charWidth: number
  height: number
  isRounded: boolean
}
type Water = { shown: number; level: number }

// The helper reports four times a second; the curtain takes ten seconds, so
// the level rises 10 points a second. This draws the frames in between.
const FRAME_MS = 16
// A countdown is constant motion, so it rises linearly.
const RISE_PER_FRAME = (10 * FRAME_MS) / 1000
// Emptying answers the person's own input: quick, and eased out (~200ms).
const DRAIN_SHARE = 0.3
const AHEAD = 2.5

const YELLOW = '#ffd43b'
const INK = '#1e1e1e'

const Fill: ClientModule<Props, Water> = (props, surface) => {
  const { level, name, textLeft, charWidth, height, isRounded } = props
  const { Box, Text } = surface.elements
  const state = surface.state

  if (state === undefined) {
    surface.setState({ shown: level, level })
    surface.every(FRAME_MS, () => {
      const now = surface.state

      if (now === undefined) {
        return
      }

      // Run a little past the last report so the motion never pauses, but
      // stay empty while the person is still moving the mouse or typing.
      const goal = now.level > 0 ? Math.min(100, now.level + AHEAD) : 0
      const gap = goal - now.shown

      if (gap === 0) {
        return
      }

      const shown =
        gap > 0
          ? // Late frames never leave it further behind than one report.
            Math.max(
              Math.min(goal, now.shown + RISE_PER_FRAME),
              now.level - AHEAD,
            )
          : gap > -0.5
            ? goal
            : now.shown + gap * DRAIN_SHARE

      surface.setState({ ...now, shown })
    })
  } else if (state.level !== level) {
    // Only the target changes: the motion carries on from where it is.
    surface.setState({ ...state, level })
  }

  const shown = surface.isMotionReduced
    ? level
    : (surface.state?.shown ?? level)

  // Letters the yellow has reached turn dark; the rest keep the theme's colour.
  const reached = (shown / 100) * surface.columns - textLeft
  const covered = Math.max(
    0,
    Math.min(name.length, Math.round(reached / charWidth)),
  )

  return (
    <Box width="100%" height={height}>
      {shown > 0 && (
        <Box
          width={`${shown}%`}
          height={height}
          backgroundColor={YELLOW}
          // A border in the fill's own colour rounds its corners, no outline.
          borderStyle={isRounded ? 'round' : undefined}
          borderColor={isRounded ? YELLOW : undefined}
        />
      )}
      <Box
        position="absolute"
        top={0}
        left={textLeft}
        height={height}
        alignItems="center"
      >
        <Text weight="semibold">
          <Text color={INK}>{name.slice(0, covered)}</Text>
          <Text>{name.slice(covered)}</Text>
        </Text>
      </Box>
    </Box>
  )
}

export default Fill
