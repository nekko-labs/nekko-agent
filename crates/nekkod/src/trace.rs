//! A picture traced to SVG shapes: flat art in, a few smooth filled paths out.
//!
//! 1. **Colours.** A palette is taken from pixels that look like their
//!    neighbours, so the blended pixels along an edge never become a colour of
//!    their own. Those take one of the two colours they lie between.
//! 2. **Regions.** Touching pixels of one colour are a region. Specks join the
//!    neighbour closest in colour, until none are left and the count is bounded.
//! 3. **Outlines.** Each outline is cut where three regions meet. Two regions
//!    fit the piece they share from the same end, so it is the same curve on
//!    both sides. Corners stay sharp; what lies between them becomes
//!    cubic curves by least squares (Schneider's method, Graphics Gems, 1990).
//!
//! Time and memory follow the picture's size, which is capped at [`MAX_SIDE`],
//! so noise or a huge picture costs no more than a detailed one.

use std::collections::HashMap;
use std::fmt::Write;

/// Larger pictures are averaged down to at most this many pixels a side.
const MAX_SIDE: usize = 1600;
/// At most this many shapes: past it, larger specks are merged away.
const MAX_REGIONS: usize = 3000;
const MAX_COLOURS: usize = 64;
/// Colours closer than this (distance in RGB) are one colour.
const SAME_COLOUR: f32 = 18.0;
/// How far a curve may run from the outline it replaces, in pixels.
const FIT: f32 = 0.6;
/// A pixel that is not drawn.
const CLEAR: u32 = u32::MAX;

type Rgb = [f32; 3];
type Point = (f32, f32);

/// `pixels` is RGBA, row by row, not premultiplied.
pub fn trace(pixels: &[u8], width: usize, height: usize) -> Result<String, String> {
    if width == 0 || height == 0 || width.checked_mul(height).and_then(|n| n.checked_mul(4)) != Some(pixels.len()) {
        return Err("the picture has no size".into());
    }
    let step = width.max(height).div_ceil(MAX_SIDE);
    let (w, h) = (width.div_ceil(step), height.div_ceil(step));
    let image = shrink(pixels, width, height, step);
    let palette_of = colours(&image, w, h);
    let regions = regions(&palette_of.labels, &palette_of.palette, w, h);
    let mut out = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 "#);
    // The last row and column of a shrunk picture may cover less than a whole step.
    let _ = write!(out, r#"{} {}">"#, width as f32 / step as f32, height as f32 / step as f32);
    draw(&regions, w, h, &mut out);
    out.push_str("</svg>");
    Ok(out)
}

/// The picture averaged over `step` by `step` squares; None where it is mostly clear.
fn shrink(pixels: &[u8], width: usize, height: usize, step: usize) -> Vec<Option<Rgb>> {
    let mut out = Vec::with_capacity(width.div_ceil(step) * height.div_ceil(step));
    for top in (0..height).step_by(step) {
        for left in (0..width).step_by(step) {
            let (mut sum, mut alpha, mut count) = ([0f32; 3], 0f32, 0f32);
            for y in top..(top + step).min(height) {
                for p in pixels[(y * width + left) * 4..(y * width + (left + step).min(width)) * 4].chunks_exact(4) {
                    let a = f32::from(p[3]);
                    for (s, &c) in sum.iter_mut().zip(p) {
                        *s += f32::from(c) * a;
                    }
                    alpha += a;
                    count += 255.0;
                }
            }
            out.push((alpha * 2.0 >= count).then(|| sum.map(|s| s / alpha)));
        }
    }
    out
}

fn distance2(a: Rgb, b: Rgb) -> f32 {
    (0..3).map(|i| (a[i] - b[i]) * (a[i] - b[i])).sum()
}

/// How far `c` is from the straight blend of `a` and `b`.
fn off_blend2(c: Rgb, a: Rgb, b: Rgb) -> f32 {
    let length = distance2(a, b);
    let along: f32 = (0..3).map(|i| (c[i] - a[i]) * (b[i] - a[i])).sum();
    let t = if length > 0.0 { (along / length).clamp(0.0, 1.0) } else { 0.0 };
    distance2(c, [0, 1, 2].map(|i| a[i] + (b[i] - a[i]) * t))
}

struct Colours {
    palette: Vec<Rgb>,
    labels: Vec<u32>,
}

/// Pixels counted in buckets of eight levels a channel, with each bucket's average.
#[derive(Default)]
struct Buckets(HashMap<u16, (Rgb, f32)>);

impl Buckets {
    fn add(&mut self, c: Rgb) {
        let key = c.iter().fold(0u16, |k, &v| (k << 5) | (v as u16 >> 3));
        let (sum, n) = self.0.entry(key).or_default();
        (0..3).for_each(|i| sum[i] += c[i]);
        *n += 1.0;
    }

    /// Adds these buckets' main colours to `palette`: the commonest first, each at least `apart` from the rest.
    fn extend(&self, palette: &mut Vec<Rgb>, apart: f32, at_least: f32) {
        let mut sorted: Vec<(u16, Rgb, f32)> = self.0.iter().map(|(&k, &(s, n))| (k, s.map(|v| v / n), n)).collect();
        sorted.sort_by(|a, b| b.2.total_cmp(&a.2).then(a.0.cmp(&b.0)));
        for (_, colour, n) in &sorted {
            if palette.len() >= MAX_COLOURS || *n < at_least {
                break;
            }
            if palette.iter().all(|p| distance2(*p, *colour) >= apart * apart) {
                palette.push(*colour);
            }
        }
    }
}

fn nearest(palette: &[Rgb], c: Rgb) -> u32 {
    let best = palette.iter().enumerate().min_by(|a, b| distance2(*a.1, c).total_cmp(&distance2(*b.1, c)));
    best.map_or(CLEAR, |(i, _)| i as u32)
}

fn colours(image: &[Option<Rgb>], w: usize, h: usize) -> Colours {
    // A pixel all four of whose neighbours look like it.
    let calm: Vec<bool> = (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            let like = |j: usize| matches!((image[i], image[j]), (Some(a), Some(b)) if distance2(a, b) < 200.0);
            (x == 0 || like(i - 1))
                && (x + 1 == w || like(i + 1))
                && (y == 0 || like(i - w))
                && (y + 1 == h || like(i + w))
        })
        .collect();
    let mut buckets = Buckets::default();
    image.iter().zip(&calm).filter(|(_, calm)| **calm).for_each(|(c, _)| buckets.add(c.unwrap_or_default()));
    let mut palette = Vec::new();
    buckets.extend(&mut palette, SAME_COLOUR, (w * h) as f32 / 20_000.0);

    let mut labels: Vec<u32> = image
        .iter()
        .zip(&calm)
        .map(|(c, calm)| if *calm { nearest(&palette, c.unwrap_or_default()) } else { CLEAR })
        .collect();

    // An edge pixel between two calm colours takes the nearer one. One that is no
    // blend of what surrounds it is a thin line or a dot, with a colour of its own.
    let calm_labels = labels.clone();
    let mut own = Vec::new();
    let mut rest = Buckets::default();
    for (i, c) in image.iter().enumerate() {
        let Some(c) = *c else { continue };
        if calm[i] {
            continue;
        }
        let (x, y) = (i % w, i / w);
        let mut near: Vec<u32> = Vec::with_capacity(4);
        for ny in y.saturating_sub(2)..(y + 3).min(h) {
            for nx in x.saturating_sub(2)..(x + 3).min(w) {
                let l = calm_labels[ny * w + nx];
                if l != CLEAR && !near.contains(&l) {
                    near.push(l);
                }
            }
        }
        let colour = |l: u32| palette[l as usize];
        let blend = near
            .iter()
            .enumerate()
            .flat_map(|(n, &a)| near[n..].iter().map(move |&b| (a, b)))
            .map(|(a, b)| (off_blend2(c, colour(a), colour(b)), a, b))
            .min_by(|a, b| a.0.total_cmp(&b.0));
        match blend {
            Some((off, a, b)) if off < 400.0 => {
                labels[i] = if distance2(c, colour(a)) <= distance2(c, colour(b)) { a } else { b };
            }
            _ => {
                rest.add(c);
                let beside =
                    near.iter().copied().min_by(|&a, &b| distance2(c, colour(a)).total_cmp(&distance2(c, colour(b))));
                own.push((i, c, beside));
            }
        }
    }
    rest.extend(&mut palette, SAME_COLOUR * 1.5, ((w * h) as f32 / 20_000.0).max(4.0));
    if palette.is_empty() {
        // A picture with no calm pixel and no common colour: whatever is there.
        rest.extend(&mut palette, SAME_COLOUR * 1.5, 1.0);
    }
    for (i, c, beside) in own {
        // A line thinner than a pixel or two is itself blended with what it crosses: take the line's colour, not the blend's.
        let line = beside.map(|b| palette[b as usize]).and_then(|b| {
            let of_line = |p: &Rgb| distance2(c, b) > 0.12 * distance2(*p, b);
            let fits =
                palette.iter().enumerate().map(|(k, p)| (off_blend2(c, b, *p), k, p)).filter(|(_, _, p)| of_line(p));
            fits.min_by(|a, b| a.0.total_cmp(&b.0)).filter(|(off, ..)| *off < 150.0).map(|(_, k, _)| k as u32)
        });
        labels[i] = line.unwrap_or_else(|| nearest(&palette, c));
    }
    Colours { palette, labels }
}

struct Regions {
    /// Which region each pixel is in, or `CLEAR`.
    of: Vec<u32>,
    colour: Vec<Rgb>,
}

fn find(parent: &mut [u32], mut i: u32) -> u32 {
    while parent[i as usize] != i {
        parent[i as usize] = parent[parent[i as usize] as usize];
        i = parent[i as usize];
    }
    i
}

/// Numbers the connected areas of equal label, side by side only. Returns each pixel's area and each area's label and size.
fn connect(labels: &[u32], w: usize) -> (Vec<u32>, Vec<u32>, Vec<u32>) {
    let mut parent: Vec<u32> = (0..labels.len() as u32).collect();
    for i in 0..labels.len() {
        for j in [(i % w != 0).then(|| i - 1), i.checked_sub(w)].into_iter().flatten() {
            if labels[i] == labels[j] {
                let (a, b) = (find(&mut parent, i as u32), find(&mut parent, j as u32));
                parent[a.max(b) as usize] = a.min(b);
            }
        }
    }
    let (mut of, mut label, mut size) = (vec![CLEAR; labels.len()], Vec::new(), Vec::new());
    for i in 0..labels.len() {
        let root = find(&mut parent, i as u32) as usize;
        if root == i {
            of[i] = label.len() as u32;
            label.push(labels[i]);
            size.push(0);
        }
        of[i] = of[root];
        size[of[i] as usize] += 1;
    }
    (of, label, size)
}

/// The picture as connected areas of one colour, without specks.
fn regions(labels: &[u32], palette: &[Rgb], w: usize, h: usize) -> Regions {
    let mut labels = labels.to_vec();
    let mut speck = (labels.len() / 16_384).clamp(6, 24) as u32;
    loop {
        let (of, label, size) = connect(&labels, w);
        let small = |r: u32| size[r as usize] < speck && label[r as usize] != CLEAR;
        let any = (0..size.len() as u32).any(small);
        if !any || size.len() == 1 {
            let count = label.iter().filter(|l| **l != CLEAR).count();
            if count > MAX_REGIONS && size.len() > 1 {
                speck *= 2;
                continue;
            }
            let colour = label.iter().map(|&l| if l == CLEAR { Rgb::default() } else { palette[l as usize] }).collect();
            let of = of.into_iter().map(|r| if label[r as usize] == CLEAR { CLEAR } else { r }).collect();
            return Regions { of, colour };
        }
        // Each speck's border with each neighbour, then the neighbour it joins.
        let mut borders: HashMap<(u32, u32), u32> = HashMap::new();
        for i in 0..of.len() {
            for j in [(i % w != 0).then(|| i - 1), i.checked_sub(w)].into_iter().flatten() {
                let (a, b) = (of[i], of[j]);
                if a != b {
                    for (from, to) in [(a, b), (b, a)] {
                        if small(from) {
                            *borders.entry((from, to)).or_default() += 1;
                        }
                    }
                }
            }
        }
        // Lowest is best: a close colour, a long border, and a neighbour that is itself no speck.
        let mut best: HashMap<u32, (f32, u32)> = HashMap::new();
        for (&(from, to), &border) in &borders {
            let (a, b) = (label[from as usize], label[to as usize]);
            let gap = if b == CLEAR { 200.0 } else { distance2(palette[a as usize], palette[b as usize]).sqrt() };
            let score = (gap + 20.0) / border as f32 * if small(to) { 4.0 } else { 1.0 };
            let entry = best.entry(from).or_insert((score, to));
            if (score, to) < *entry {
                *entry = (score, to);
            }
        }
        // Specks may choose each other: the group takes its largest member's colour.
        let mut parent: Vec<u32> = (0..size.len() as u32).collect();
        for r in 0..size.len() as u32 {
            if let Some(&(_, to)) = best.get(&r) {
                let (a, b) = (find(&mut parent, r), find(&mut parent, to));
                let (a, b) = if (size[a as usize], b) > (size[b as usize], a) { (a, b) } else { (b, a) };
                parent[b as usize] = a;
            }
        }
        let lead: Vec<u32> = (0..size.len() as u32).map(|r| find(&mut parent, r)).collect();
        labels.iter_mut().zip(&of).for_each(|(l, &r)| *l = label[lead[r as usize] as usize]);
        debug_assert_eq!(labels.len(), w * h);
    }
}

/// Steps along the pixel grid: right, down, left, up.
const STEPS: [(isize, isize); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];

/// The lines between pixels, walked with a region on the right-hand side.
struct Grid<'a> {
    of: &'a [u32],
    w: isize,
    h: isize,
}

impl Grid<'_> {
    fn at(&self, x: isize, y: isize) -> u32 {
        if x < 0 || y < 0 || x >= self.w || y >= self.h { CLEAR } else { self.of[(y * self.w + x) as usize] }
    }

    /// The pixels right and left of the step from corner (x, y) in direction `d`.
    fn sides(&self, x: isize, y: isize, d: usize) -> (u32, u32) {
        match d {
            0 => (self.at(x, y), self.at(x, y - 1)),
            1 => (self.at(x - 1, y), self.at(x, y)),
            2 => (self.at(x - 1, y - 1), self.at(x - 1, y)),
            _ => (self.at(x, y - 1), self.at(x - 1, y - 1)),
        }
    }

    /// Three or more outlines meet at this corner.
    fn junction(&self, x: isize, y: isize) -> bool {
        (0..4)
            .filter(|&d| {
                let (a, b) = self.sides(x, y, d);
                a != b
            })
            .count()
            > 2
    }
}

struct Shape {
    region: u32,
    /// Twice the area inside the outline: outer ones are positive.
    area: i64,
    /// Everything around it is one region.
    alone: bool,
    path: String,
}

fn draw(regions: &Regions, w: usize, h: usize, out: &mut String) {
    let grid = Grid { of: &regions.of, w: w as isize, h: h as isize };
    // With nothing clear, a shape needs no holes: what is inside it is drawn over it, and no seam can show.
    let solid = !regions.of.contains(&CLEAR);
    let mut seen = vec![0u8; (w + 1) * (h + 1)];
    let mut shapes: Vec<Shape> = Vec::new();
    for y in 0..=h as isize {
        for x in 0..=w as isize {
            for d in 0..4 {
                let (inside, outside) = grid.sides(x, y, d);
                if inside == CLEAR || inside == outside || seen[y as usize * (w + 1) + x as usize] & (1 << d) != 0 {
                    continue;
                }
                let (corners, area, alone) = walk(&grid, (x, y, d), &mut seen);
                if area < 0 && solid {
                    continue;
                }
                shapes.push(Shape { region: inside, area, alone, path: outline(&grid, &corners) });
            }
        }
    }
    if !solid {
        // Holes go with their region.
        shapes.sort_by_key(|s| (s.region, -s.area));
        let mut whole: Vec<Shape> = Vec::new();
        for s in shapes {
            match whole.last_mut() {
                Some(last) if last.region == s.region => last.path.push_str(&s.path),
                _ => whole.push(s),
            }
        }
        shapes = whole;
    }
    // What contains another shape is larger, so it is drawn first.
    shapes.sort_by_key(|s| (-s.area, s.region));
    for s in &shapes {
        let [r, g, b] = regions.colour[s.region as usize].map(|v| v.round() as u8);
        // Side by side, two smooth edges let what is under them show as a hairline: a thin stroke covers it.
        let seam = if s.alone && solid {
            String::new()
        } else {
            format!(r##" stroke="#{r:02x}{g:02x}{b:02x}" stroke-width=".6""##)
        };
        let _ = write!(out, r##"<path fill="#{r:02x}{g:02x}{b:02x}"{seam} fill-rule="evenodd" d="{}"/>"##, s.path);
    }
}

/// One closed outline as grid corners, from a starting step, marking its steps seen.
fn walk(grid: &Grid, start: (isize, isize, usize), seen: &mut [u8]) -> (Vec<(isize, isize)>, i64, bool) {
    let (mut x, mut y, mut d) = start;
    let (region, around) = grid.sides(x, y, d);
    let (mut corners, mut area, mut alone) = (Vec::new(), 0i64, around != CLEAR);
    loop {
        seen[(y * (grid.w + 1) + x) as usize] |= 1 << d;
        corners.push((x, y));
        alone &= grid.sides(x, y, d).1 == around;
        let (dx, dy) = STEPS[d];
        area += (x * dy - y * dx) as i64;
        (x, y) = (x + dx, y + dy);
        // Turn towards the region first, so an area joined only at a corner stays two shapes.
        d = [(d + 1) % 4, d, (d + 3) % 4]
            .into_iter()
            .find(|&n| {
                let (inside, outside) = grid.sides(x, y, n);
                inside == region && outside != region
            })
            .unwrap_or((d + 2) % 4);
        if (x, y, d) == start {
            return (corners, area, alone);
        }
    }
}

/// A closed outline as SVG path data.
fn outline(grid: &Grid, corners: &[(isize, isize)]) -> String {
    let n = corners.len();
    let cuts: Vec<usize> = (0..n).filter(|&i| grid.junction(corners[i].0, corners[i].1)).collect();
    let mut pen = Pen::default();
    if cuts.is_empty() {
        // The same start and direction whichever region asks.
        let start = (0..n).min_by_key(|&i| (corners[i].1, corners[i].0)).unwrap_or(0);
        let mut ring: Vec<(isize, isize)> = (0..=n).map(|i| corners[(start + i) % n]).collect();
        let flip = ring[1] > ring[n - 1];
        if flip {
            ring.reverse();
        }
        pen.run(fit_outline(&ring, true), flip);
    }
    for (k, &from) in cuts.iter().enumerate() {
        let to = cuts.get(k + 1).copied().unwrap_or(cuts[0] + n);
        let mut piece: Vec<(isize, isize)> = (from..=to).map(|i| corners[i % n]).collect();
        let last = piece.len() - 1;
        let flip = (piece[0], piece[1]) > (piece[last], piece[last - 1]);
        if flip {
            piece.reverse();
        }
        pen.run(fit_outline(&piece, false), flip);
    }
    pen.out.push('z');
    pen.out
}

/// A straight line, or a curve with its two handles.
#[derive(Clone, Copy)]
struct Segment {
    from: Point,
    handles: Option<(Point, Point)>,
    to: Point,
}

/// Writes segments in tenths of a pixel, relative, so rounding never adds up.
#[derive(Default)]
struct Pen {
    out: String,
    at: Option<(i32, i32)>,
}

impl Pen {
    fn run(&mut self, mut segments: Vec<Segment>, flip: bool) {
        if flip {
            segments.reverse();
            for s in &mut segments {
                *s = Segment { from: s.to, handles: s.handles.map(|(a, b)| (b, a)), to: s.from };
            }
        }
        let tenths = |p: Point| ((p.0 * 10.0).round() as i32, (p.1 * 10.0).round() as i32);
        for s in segments {
            if self.at.is_none() {
                self.out.push('M');
                self.at = Some((0, 0));
                self.pair(tenths(s.from), (0, 0), true);
                self.at = Some(tenths(s.from));
            }
            let base = self.at.unwrap_or_default();
            let to = tenths(s.to);
            if let Some((a, b)) = s.handles {
                self.out.push('c');
                self.pair(tenths(a), base, true);
                self.pair(tenths(b), base, false);
                self.pair(to, base, false);
            } else if to != base {
                self.out.push('l');
                self.pair(to, base, true);
            }
            self.at = Some(to);
        }
    }

    fn pair(&mut self, p: (i32, i32), base: (i32, i32), first: bool) {
        for (i, v) in [p.0 - base.0, p.1 - base.1].into_iter().enumerate() {
            if v >= 0 && !(first && i == 0) {
                self.out.push(' ');
            }
            let (whole, part) = (v.abs() / 10, v.abs() % 10);
            let sign = if v < 0 { "-" } else { "" };
            let _ = match (whole, part) {
                (_, 0) => write!(self.out, "{sign}{whole}"),
                (0, _) => write!(self.out, "{sign}.{part}"),
                _ => write!(self.out, "{sign}{whole}.{part}"),
            };
        }
    }
}

fn sub(a: Point, b: Point) -> Point {
    (a.0 - b.0, a.1 - b.1)
}
fn add(a: Point, b: Point, k: f32) -> Point {
    (a.0 + b.0 * k, a.1 + b.1 * k)
}
fn dot(a: Point, b: Point) -> f32 {
    a.0 * b.0 + a.1 * b.1
}
fn length(a: Point) -> f32 {
    dot(a, a).sqrt()
}
fn unit(a: Point) -> Point {
    let l = length(a);
    if l > 0.0 { (a.0 / l, a.1 / l) } else { (0.0, 0.0) }
}

/// Points either side that give a smoothed curve's direction: fewer would read the pixel grid's steps instead.
const HEADING: usize = 8;
/// Steps either side that show a corner.
const REACH: usize = 5;

/// One piece of outline, from grid corners to lines and curves. A `closed`
/// piece ends where it starts.
fn fit_outline(corners: &[(isize, isize)], closed: bool) -> Vec<Segment> {
    // The middle of each step: a staircase becomes the slope it stands for.
    let mids: Vec<Point> =
        corners.windows(2).map(|p| ((p[0].0 + p[1].0) as f32 / 2.0, (p[0].1 + p[1].1) as f32 / 2.0)).collect();
    let n = mids.len();
    let ends = corners.first().zip(corners.last()).map(|(a, b)| ((a.0 as f32, a.1 as f32), (b.0 as f32, b.1 as f32)));
    let Some((first, last)) = ends else { return Vec::new() };
    let at = |i: isize| {
        if closed { mids[i.rem_euclid(n as isize) as usize] } else { mids[i.clamp(0, n as isize - 1) as usize] }
    };

    // How sharply the outline turns between steps i - 1 and i.
    let reach = REACH.min(n / 8).max(1) as isize;
    let turn = |i: isize, reach: isize| {
        let before = unit(sub(at(i - 1), at(i - 1 - reach)));
        let after = unit(sub(at(i + reach), at(i)));
        dot(before, after).clamp(-1.0, 1.0).acos()
    };
    let inner = if closed { 0..n as isize } else { reach + 1..n as isize - reach };
    let mut sharp: Vec<(isize, Point)> = Vec::new();
    if n >= 8 {
        let turns: Vec<f32> = inner.clone().map(|i| turn(i, reach)).collect();
        let get = |k: isize| {
            let len = turns.len() as isize;
            if closed {
                turns[k.rem_euclid(len) as usize]
            } else {
                turns.get(k.max(0) as usize).copied().unwrap_or(0.0)
            }
        };
        for (k, i) in inner.enumerate() {
            let (k, t) = (k as isize, turns[k]);
            let peak = (1..=reach).all(|o| t > get(k - o) && t >= get(k + o));
            // A bend turns twice as far over twice the length; a corner has its whole turn at one place.
            if t > 0.6 && peak && t > turn(i, reach * 2) * 0.72 {
                let before = (at(i - 2), sub(at(i - 2), at(i - 1 - reach)));
                let after = (at(i + 1), sub(at(i + 1), at(i + reach)));
                let grid = corners[i as usize % (corners.len() - 1)];
                let grid = (grid.0 as f32, grid.1 as f32);
                let met = meet(before, after).filter(|p| length(sub(*p, grid)) < 1.8);
                sharp.push((i, met.unwrap_or(grid)));
            }
        }
    }

    let mut out = Vec::new();
    if closed && sharp.is_empty() {
        let ring: Vec<Point> = smooth(&(0..=n as isize).map(at).collect::<Vec<_>>(), true);
        let k = HEADING.min((ring.len() - 1) / 4);
        let around = unit(sub(ring[k], ring[ring.len() - 1 - k]));
        fit(&ring, around, (-around.0, -around.1), &mut out);
        return out;
    }
    let mut stops: Vec<(isize, Point)> = Vec::new();
    if closed {
        stops.extend(&sharp);
        stops.push((sharp[0].0 + n as isize, sharp[0].1));
    } else {
        stops.push((0, first));
        stops.extend(&sharp);
        stops.push((n as isize, last));
    }
    for pair in stops.windows(2) {
        let ((i, a), (j, b)) = (pair[0], pair[1]);
        // The steps touching a corner were rounded off by it.
        let (skip_a, skip_b) = (isize::from(j - i > 3), isize::from(j - i > 3));
        let mut points = vec![a];
        points.extend((i + skip_a..j - skip_b).map(at));
        points.push(b);
        let points = smooth(&points, false);
        if straight(&points, 0.6) {
            out.push(Segment { from: a, handles: None, to: b });
            continue;
        }
        let k = HEADING.min(points.len() - 1);
        let (start, end) = (unit(sub(points[k], a)), unit(sub(points[points.len() - 1 - k], b)));
        fit(&points, start, end, &mut out);
    }
    out
}

/// Where the line through `a` along its direction crosses the one through `b`.
fn meet(a: (Point, Point), b: (Point, Point)) -> Option<Point> {
    let cross = a.1.0 * b.1.1 - a.1.1 * b.1.0;
    if cross.abs() < 0.2 * length(a.1) * length(b.1) {
        return None;
    }
    let between = sub(b.0, a.0);
    Some(add(a.0, a.1, (between.0 * b.1.1 - between.1 * b.1.0) / cross))
}

/// Evens out the pixel grid's steps, keeping the ends.
fn smooth(points: &[Point], closed: bool) -> Vec<Point> {
    let n = points.len();
    let mut out = points.to_vec();
    for _ in 0..8 {
        let old = out.clone();
        for i in 1..n.saturating_sub(1) {
            out[i] = (
                (old[i - 1].0 + 2.0 * old[i].0 + old[i + 1].0) / 4.0,
                (old[i - 1].1 + 2.0 * old[i].1 + old[i + 1].1) / 4.0,
            );
        }
        if closed && n > 2 {
            let ends = (old[n - 2].0 + 2.0 * old[0].0 + old[1].0, old[n - 2].1 + 2.0 * old[0].1 + old[1].1);
            out[0] = (ends.0 / 4.0, ends.1 / 4.0);
            out[n - 1] = out[0];
        }
    }
    out
}

/// The longest run fitted at once, so a long outline takes time in proportion to its length.
const LONGEST: usize = 240;

/// Lines and curves within [`FIT`] of `points`, leaving along `start` and arriving against `end`.
fn fit(points: &[Point], start: Point, end: Point, out: &mut Vec<Segment>) {
    let n = points.len();
    let (from, to) = (points[0], points[n - 1]);
    if n < 3 || straight(points, 0.3) {
        out.push(Segment { from, handles: None, to });
        return;
    }
    let mut worst = n / 2;
    if n <= LONGEST {
        // How far along each point is, 0 to 1, improved a few times by where the curve comes closest.
        let mut u = vec![0f32; n];
        for i in 1..n {
            u[i] = u[i - 1] + length(sub(points[i], points[i - 1]));
        }
        let total = u[n - 1];
        u.iter_mut().for_each(|v| *v /= total.max(f32::EPSILON));
        for round in 0..4 {
            let (a, b) = handles(points, &u, start, end);
            let mut off = 0.0;
            for i in 1..n - 1 {
                let d = length(sub(curve(from, a, b, to, u[i]), points[i]));
                if d > off {
                    (off, worst) = (d, i);
                }
            }
            if off <= FIT {
                out.push(Segment { from, handles: Some((a, b)), to });
                return;
            }
            if off > FIT * 6.0 || round == 3 {
                break;
            }
            for i in 1..n - 1 {
                u[i] = closest(from, a, b, to, points[i], u[i]);
            }
        }
    }
    let worst = worst.clamp(1, n - 2);
    let k = HEADING.min(worst).min(n - 1 - worst);
    let (before, after) = (worst - k, worst + k);
    let through = unit(sub(points[before], points[after]));
    fit(&points[..=worst], start, through, out);
    fit(&points[worst..], (-through.0, -through.1), end, out);
}

/// Every point is within `by` of the straight line between the ends.
fn straight(points: &[Point], by: f32) -> bool {
    let (from, to) = (points[0], points[points.len() - 1]);
    let along = unit(sub(to, from));
    from != to
        && points.iter().all(|p| {
            let d = sub(*p, from);
            (d.0 * along.1 - d.1 * along.0).abs() < by && dot(d, along) > -0.5
        })
}

fn curve(p0: Point, p1: Point, p2: Point, p3: Point, t: f32) -> Point {
    let s = 1.0 - t;
    let (a, b, c, d) = (s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t);
    (a * p0.0 + b * p1.0 + c * p2.0 + d * p3.0, a * p0.1 + b * p1.1 + c * p2.1 + d * p3.1)
}

/// One Newton step towards the place on the curve closest to `p`.
fn closest(p0: Point, p1: Point, p2: Point, p3: Point, p: Point, t: f32) -> f32 {
    let s = 1.0 - t;
    let (d0, d1, d2) = (sub(p1, p0), sub(p2, p1), sub(p3, p2));
    let first = |i: fn(Point) -> f32| 3.0 * (s * s * i(d0) + 2.0 * s * t * i(d1) + t * t * i(d2));
    let second = |i: fn(Point) -> f32| 6.0 * (s * (i(d1) - i(d0)) + t * (i(d2) - i(d1)));
    let (v, a) = ((first(|p| p.0), first(|p| p.1)), (second(|p| p.0), second(|p| p.1)));
    let gap = sub(curve(p0, p1, p2, p3, t), p);
    let slope = dot(v, v) + dot(gap, a);
    if slope.abs() < 1e-6 { t } else { (t - dot(gap, v) / slope).clamp(0.0, 1.0) }
}

/// The two handles, along the given directions, whose curve is closest to `points` at `u`.
fn handles(points: &[Point], u: &[f32], start: Point, end: Point) -> (Point, Point) {
    let (from, to) = (points[0], points[points.len() - 1]);
    let (mut c00, mut c01, mut c11, mut x0, mut x1) = (0f32, 0f32, 0f32, 0f32, 0f32);
    for (p, &t) in points.iter().zip(u) {
        let s = 1.0 - t;
        let (b1, b2) = (3.0 * s * s * t, 3.0 * s * t * t);
        let (a0, a1) = ((start.0 * b1, start.1 * b1), (end.0 * b2, end.1 * b2));
        let rest = sub(*p, curve(from, from, to, to, t));
        c00 += dot(a0, a0);
        c01 += dot(a0, a1);
        c11 += dot(a1, a1);
        x0 += dot(a0, rest);
        x1 += dot(a1, rest);
    }
    let det = c00 * c11 - c01 * c01;
    let span = length(sub(to, from));
    let (mut a, mut b) =
        if det.abs() > 1e-6 { ((x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det) } else { (0.0, 0.0) };
    let (low, high) = (span * 0.01, points.len() as f32 * 2.0);
    if !(low..high).contains(&a) || !(low..high).contains(&b) {
        (a, b) = (span / 3.0, span / 3.0);
    }
    (add(from, start, a), add(to, end, b))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(w: usize, h: usize, colour: impl Fn(usize, usize) -> [u8; 4]) -> Vec<u8> {
        (0..w * h).flat_map(|i| colour(i % w, i / w)).collect()
    }

    const WHITE: [u8; 4] = [255, 255, 255, 255];
    const BLUE: [u8; 4] = [16, 96, 224, 255];

    #[test]
    fn a_square_keeps_its_corners_and_colour() {
        let svg = trace(
            &picture(64, 64, |x, y| if (16..48).contains(&x) && (16..48).contains(&y) { BLUE } else { WHITE }),
            64,
            64,
        )
        .unwrap();
        assert!(svg.contains(r#"viewBox="0 0 64 64""#), "{svg}");
        assert!(svg.contains(r##"<path fill="#1060e0" fill-rule="evenodd" d="M16 16"##), "{svg}");
        // Four straight sides each, and no seam stroke where one shape lies wholly on another.
        assert!(
            !svg.contains('c') || !svg.split("d=\"").skip(1).any(|d| d.split('"').next().unwrap().contains('c')),
            "{svg}"
        );
        assert_eq!(svg.matches("<path").count(), 2, "{svg}");
        assert!(!svg.split("#1060e0").nth(1).unwrap().contains("stroke"), "{svg}");
    }

    #[test]
    fn a_circle_becomes_a_few_curves() {
        let inside = |x: usize, y: usize| (x as f32 - 99.5).hypot(y as f32 - 99.5) < 70.0;
        let svg = trace(&picture(200, 200, |x, y| if inside(x, y) { BLUE } else { WHITE }), 200, 200).unwrap();
        let path = svg.split("#1060e0").nth(1).unwrap().split("d=\"").nth(1).unwrap().split('"').next().unwrap();
        let curves = path.matches('c').count();
        assert!((2..=12).contains(&curves) && !path.contains('l'), "{path}");
    }

    #[test]
    fn an_edge_blend_or_a_speck_adds_no_colour() {
        let svg = trace(
            &picture(128, 128, |x, y| match x {
                _ if (x, y) == (20, 20) => [255, 0, 0, 255],
                0..64 => WHITE,
                64 => [135, 175, 240, 255],
                _ => BLUE,
            }),
            128,
            128,
        )
        .unwrap();
        assert_eq!(svg.matches("<path").count(), 2, "{svg}");
    }

    #[test]
    fn what_is_clear_stays_clear() {
        let ring = |x: usize, y: usize| {
            let d = (x as f32 - 63.5).hypot(y as f32 - 63.5);
            if (25.0..50.0).contains(&d) { BLUE } else { [0, 0, 0, 0] }
        };
        let svg = trace(&picture(128, 128, ring), 128, 128).unwrap();
        // One shape with its hole, two outlines.
        assert_eq!((svg.matches("<path").count(), svg.matches('z').count()), (1, 2), "{svg}");
        let empty = trace(&picture(32, 32, |_, _| [9, 9, 9, 0]), 32, 32).unwrap();
        assert!(!empty.contains("<path"), "{empty}");
    }

    #[test]
    fn noise_stays_bounded() {
        let mut seed = 1u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 24) as u8
        };
        let pixels: Vec<u8> = (0..700 * 700).flat_map(|_| [next(), next(), next(), 255]).collect();
        let svg = trace(&pixels, 700, 700).unwrap();
        assert!(svg.matches("<path").count() <= MAX_REGIONS && svg.len() < 2_000_000, "{}", svg.len());
    }

    #[test]
    fn a_large_picture_keeps_its_size() {
        let svg = trace(&picture(4001, 30, |x, _| if x < 2000 { BLUE } else { WHITE }), 4001, 30).unwrap();
        assert!(svg.contains(r#"width="4001" height="30""#), "{}", &svg[..120]);
        assert_eq!(svg.matches("<path").count(), 2);
        assert!(trace(&[0; 7], 2, 1).is_err() && trace(&[], 0, 0).is_err());
    }
}
