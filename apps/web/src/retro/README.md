# Retro design system

`colors_and_type.css` and `components.css` are copied from the design folder
of [Retro.NET](https://github.com/owen800q/Retro.NET) (MIT). `icons.svg` is
the copy used by llm-web-chat, which carries the icon colour styles inside
the sprite (the Retro.NET copy has them stripped, so its icons render black
when loaded from an external file). Change the files at the source first and
copy them over, so the projects stay in step.

The only local change: the `@font-face` rule for `MicrosoftSansSerif.ttf` is
removed from `colors_and_type.css`, because the font file is not shipped in
this repository.
