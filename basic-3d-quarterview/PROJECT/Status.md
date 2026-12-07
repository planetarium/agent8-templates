# Status — basic-3d-quarterview

## Implemented

- Fixed 45° quarterview follow camera (wheel zoom, no rotation)
- World-relative walk / run (Shift or stick at the rim) / jump with coyote
  time, input buffer, consume-on-jump; step-up, ramp, moving platform, height field (all
  tested)
- verse8 base character with retargeted mixamo clips: states idle/walk/run/sprint/jump/fall/swim, moves set through `anim.action` (player) / `source.action` (`<AnimatedModel>`): attack, punch, kick, cast, hit, death …; rifle (idle/walk/run) and pistol (idle/run) clips while holding a gun
- Keyboard and touch joystick + JUMP
- Empty stage: floor, sky, fog, hemisphere light, shadowed sun
- Lazy rapier demo (`?physics=1` or `PHYSICS_DEMO = true`)

## Not yet

- Sound, game rules, click-to-move
- Multiplayer (`@agent8/gameserver` unwired)
