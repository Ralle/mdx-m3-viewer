# The `ours` branch

Our own build of the viewer: upstream `master` plus the fixes from the
`feat/*` and `fix/*` branches, plus support for the newer Warcraft 3 model
versions. It isn't meant to be merged upstream.

## MDX versions

| Version | What changed |
| --- | --- |
| 1100 | No shader string per material. HD layers are merged into one layer with a shader type and a list of textures. |
| 1200 | Lights: shadow intensity. |
| 1300 | Lights: a shadow casting flag (between the type and the attenuation), and a shadow casting range. |
| 1400 | Skins are 16 bit per element, and the count is of elements. |
| 1600 | Lights: quadratic falloff, linear falloff, and damping. |
| 1800 | The top byte of a camera's size is a variant. New camera tracks. |

- A texture's slot in a 1100+ layer is its position in the list. The stored type
  is 0 for animated textures.
- Some old models claim a made up version (1300 for example). When a model fails
  to parse, it is tried again as version 800.
- Some models have an invisible box billions of units wide, which their extent
  includes. When the extent is over 10 times the size of what can be seen, the
  bounds are measured from the visible geosets instead.
- HD rendering is an approximation. There is no environment lighting.

## Building a package

```bash
npm install
npm run build:cjs
npm pack
```

Bump the `-ours.N` suffix in `package.json` for every package that is handed out.

## Credits

The format of versions 1200-1800 was learned from
[WhiteoutLib](https://github.com/FernandoS27/WhiteoutLib), which is BSD-3-Clause.
Its notice is in [THIRD-PARTY.md](THIRD-PARTY.md).
