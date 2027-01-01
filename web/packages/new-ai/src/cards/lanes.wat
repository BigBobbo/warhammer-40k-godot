;; The sums of the small networks, four at a time. Lengths are in bytes, multiples of 16. Built into lanes.ts by scripts/build-lanes.mjs.
(module
  (import "e" "m" (memory 1))
  ;; out += w[j] * clamp(x[j], lo[j], hi[j]) for every number of a card; w[j] is a row of `row` bytes; zeros cost nothing
  (func (export "read") (param $x i32) (param $n i32) (param $lo i32) (param $hi i32) (param $w i32) (param $row i32) (param $out i32)
    (local $v f32) (local $s v128) (local $q i32) (local $end i32)
    (local.set $end (i32.add (local.get $x) (i32.shl (local.get $n) (i32.const 2))))
    (block $done (loop $next
      (br_if $done (i32.ge_u (local.get $x) (local.get $end)))
      (local.set $v (f32.min (f32.max (f32.load (local.get $x)) (f32.load (local.get $lo))) (f32.load (local.get $hi))))
      (if (f32.ne (local.get $v) (f32.const 0)) (then
        (local.set $s (f32x4.splat (local.get $v)))
        (local.set $q (i32.const 0))
        (loop $row4
          (v128.store (i32.add (local.get $out) (local.get $q)) (f32x4.add (v128.load (i32.add (local.get $out) (local.get $q))) (f32x4.mul (v128.load (i32.add (local.get $w) (local.get $q))) (local.get $s))))
          (local.set $q (i32.add (local.get $q) (i32.const 16)))
          (br_if $row4 (i32.lt_u (local.get $q) (local.get $row))))))
      (local.set $x (i32.add (local.get $x) (i32.const 4)))
      (local.set $lo (i32.add (local.get $lo) (i32.const 4)))
      (local.set $hi (i32.add (local.get $hi) (i32.const 4)))
      (local.set $w (i32.add (local.get $w) (local.get $row)))
      (br $next))))
  ;; the same where every network has its own input: h[j] is a lane per network, w[j][i] too
  (func (export "pass") (param $h i32) (param $n i32) (param $w i32) (param $row i32) (param $lanes i32) (param $out i32)
    (local $j i32) (local $i i32) (local $l i32) (local $o i32)
    (loop $in
      (local.set $i (i32.const 0))
      (loop $to
        (local.set $l (i32.const 0))
        (loop $lane
          (local.set $o (i32.add (local.get $out) (i32.add (local.get $i) (local.get $l))))
          (v128.store (local.get $o) (f32x4.add (v128.load (local.get $o)) (f32x4.mul (v128.load (i32.add (local.get $w) (i32.add (local.get $i) (local.get $l)))) (v128.load (i32.add (local.get $h) (local.get $l))))))
          (local.set $l (i32.add (local.get $l) (i32.const 16)))
          (br_if $lane (i32.lt_u (local.get $l) (local.get $lanes))))
        (local.set $i (i32.add (local.get $i) (local.get $lanes)))
        (br_if $to (i32.lt_u (local.get $i) (local.get $row))))
      (local.set $h (i32.add (local.get $h) (local.get $lanes)))
      (local.set $w (i32.add (local.get $w) (local.get $row)))
      (local.set $j (i32.add (local.get $j) (i32.const 1)))
      (br_if $in (i32.lt_u (local.get $j) (local.get $n)))))
  (func (export "relu") (param $p i32) (param $len i32) (local $q i32)
    (loop $a
      (v128.store (i32.add (local.get $p) (local.get $q)) (f32x4.max (v128.load (i32.add (local.get $p) (local.get $q))) (v128.const f32x4 0 0 0 0)))
      (local.set $q (i32.add (local.get $q) (i32.const 16)))
      (br_if $a (i32.lt_u (local.get $q) (local.get $len)))))
  ;; a card onto its pile: added to the sum, and the strongest of each kept when `top` is not 0
  (func (export "pile") (param $v i32) (param $sum i32) (param $top i32) (param $len i32) (local $q i32) (local $x v128)
    (loop $a
      (local.set $x (v128.load (i32.add (local.get $v) (local.get $q))))
      (v128.store (i32.add (local.get $sum) (local.get $q)) (f32x4.add (v128.load (i32.add (local.get $sum) (local.get $q))) (local.get $x)))
      (if (local.get $top) (then (v128.store (i32.add (local.get $top) (local.get $q)) (f32x4.max (v128.load (i32.add (local.get $top) (local.get $q))) (local.get $x)))))
      (local.set $q (i32.add (local.get $q) (i32.const 16)))
      (br_if $a (i32.lt_u (local.get $q) (local.get $len)))))
  (func (export "share") (param $p i32) (param $len i32) (param $by f32) (local $q i32) (local $s v128)
    (local.set $s (f32x4.splat (local.get $by)))
    (loop $a
      (v128.store (i32.add (local.get $p) (local.get $q)) (f32x4.div (v128.load (i32.add (local.get $p) (local.get $q))) (local.get $s)))
      (local.set $q (i32.add (local.get $q) (i32.const 16)))
      (br_if $a (i32.lt_u (local.get $q) (local.get $len)))))
  (func (export "less") (param $a i32) (param $b i32) (param $out i32) (param $len i32) (local $q i32)
    (loop $l
      (v128.store (i32.add (local.get $out) (local.get $q)) (f32x4.sub (v128.load (i32.add (local.get $a) (local.get $q))) (v128.load (i32.add (local.get $b) (local.get $q)))))
      (local.set $q (i32.add (local.get $q) (i32.const 16)))
      (br_if $l (i32.lt_u (local.get $q) (local.get $len)))))
  ;; ── to the last digit ──
  ;; What net.ts gives, rounding and all: there a product is made and added in double precision, and only the sum is rounded.
  ;; "read" that way
  (func (export "readExact") (param $x i32) (param $n i32) (param $lo i32) (param $hi i32) (param $w i32) (param $row i32) (param $out i32)
    (local $v f32) (local $s v128) (local $q i32) (local $end i32) (local $o i32)
    (local.set $end (i32.add (local.get $x) (i32.shl (local.get $n) (i32.const 2))))
    (block $done (loop $next
      (br_if $done (i32.ge_u (local.get $x) (local.get $end)))
      (local.set $v (f32.min (f32.max (f32.load (local.get $x)) (f32.load (local.get $lo))) (f32.load (local.get $hi))))
      (if (f32.ne (local.get $v) (f32.const 0)) (then
        (local.set $s (f64x2.splat (f64.promote_f32 (local.get $v))))
        (local.set $q (i32.const 0))
        (loop $row2
          (local.set $o (i32.add (local.get $out) (local.get $q)))
          (v128.store64_lane 0 (local.get $o) (f32x4.demote_f64x2_zero (f64x2.add (f64x2.promote_low_f32x4 (v128.load64_zero (local.get $o)))
            (f64x2.mul (f64x2.promote_low_f32x4 (v128.load64_zero (i32.add (local.get $w) (local.get $q)))) (local.get $s)))))
          (local.set $q (i32.add (local.get $q) (i32.const 8)))
          (br_if $row2 (i32.lt_u (local.get $q) (local.get $row))))))
      (local.set $x (i32.add (local.get $x) (i32.const 4)))
      (local.set $lo (i32.add (local.get $lo) (i32.const 4)))
      (local.set $hi (i32.add (local.get $hi) (i32.const 4)))
      (local.set $w (i32.add (local.get $w) (local.get $row)))
      (br $next))))
  ;; "pass" that way, for the difference between h and was: out[i] += w[j][i] * (h[j] - was[j])
  (func (export "passExact") (param $h i32) (param $was i32) (param $n i32) (param $w i32) (param $row i32) (param $lanes i32) (param $out i32)
    (local $l i32) (local $q i32) (local $o i32) (local $d v128)
    (loop $in
      (local.set $l (i32.const 0))
      (loop $two
        (local.set $d (f64x2.sub (f64x2.promote_low_f32x4 (v128.load64_zero (i32.add (local.get $h) (local.get $l)))) (f64x2.promote_low_f32x4 (v128.load64_zero (i32.add (local.get $was) (local.get $l))))))
        (if (v128.any_true (f64x2.ne (local.get $d) (v128.const f64x2 0 0))) (then
          (local.set $q (local.get $l))
          (loop $to
            (local.set $o (i32.add (local.get $out) (local.get $q)))
            (v128.store64_lane 0 (local.get $o) (f32x4.demote_f64x2_zero (f64x2.add (f64x2.promote_low_f32x4 (v128.load64_zero (local.get $o)))
              (f64x2.mul (f64x2.promote_low_f32x4 (v128.load64_zero (i32.add (local.get $w) (local.get $q)))) (local.get $d)))))
            (local.set $q (i32.add (local.get $q) (local.get $lanes)))
            (br_if $to (i32.lt_u (local.get $q) (local.get $row))))))
        (local.set $l (i32.add (local.get $l) (i32.const 8)))
        (br_if $two (i32.lt_u (local.get $l) (local.get $lanes))))
      (local.set $h (i32.add (local.get $h) (local.get $lanes)))
      (local.set $was (i32.add (local.get $was) (local.get $lanes)))
      (local.set $w (i32.add (local.get $w) (local.get $row)))
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (br_if $in (local.get $n))))
  ;; a row of weights times the input, in four sums that are added up at the end (judge/learned.ts)
  (func $dot (export "dot") (param $w i32) (param $v i32) (param $n i32) (result f64)
    (local $ab v128) (local $cd v128) (local $a f64) (local $x v128) (local $y v128)
    (block $done (loop $four
      (br_if $done (i32.lt_s (local.get $n) (i32.const 4)))
      (local.set $x (v128.load (local.get $w)))
      (local.set $y (v128.load (local.get $v)))
      (local.set $ab (f64x2.add (local.get $ab) (f64x2.mul (f64x2.promote_low_f32x4 (local.get $x)) (f64x2.promote_low_f32x4 (local.get $y)))))
      (local.set $cd (f64x2.add (local.get $cd) (f64x2.mul (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 8 9 10 11 12 13 14 15 (local.get $x) (local.get $x)))
        (f64x2.promote_low_f32x4 (i8x16.shuffle 8 9 10 11 12 13 14 15 8 9 10 11 12 13 14 15 (local.get $y) (local.get $y))))))
      (local.set $w (i32.add (local.get $w) (i32.const 16)))
      (local.set $v (i32.add (local.get $v) (i32.const 16)))
      (local.set $n (i32.sub (local.get $n) (i32.const 4)))
      (br $four)))
    (local.set $a (f64x2.extract_lane 0 (local.get $ab)))
    (block $done (loop $one
      (br_if $done (i32.eqz (local.get $n)))
      (local.set $a (f64.add (local.get $a) (f64.mul (f64.promote_f32 (f32.load (local.get $w))) (f64.promote_f32 (f32.load (local.get $v))))))
      (local.set $w (i32.add (local.get $w) (i32.const 4)))
      (local.set $v (i32.add (local.get $v) (i32.const 4)))
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (br $one)))
    (f64.add (f64.add (f64.add (local.get $a) (f64x2.extract_lane 1 (local.get $ab))) (f64x2.extract_lane 0 (local.get $cd))) (f64x2.extract_lane 1 (local.get $cd))))
  ;; a layer of them: out = b + w * v
  (func (export "rows") (param $w i32) (param $b i32) (param $v i32) (param $n i32) (param $out i32) (param $rows i32)
    (loop $next
      (f32.store (local.get $out) (f32.demote_f64 (f64.add (f64.promote_f32 (f32.load (local.get $b))) (call $dot (local.get $w) (local.get $v) (local.get $n)))))
      (local.set $w (i32.add (local.get $w) (i32.shl (local.get $n) (i32.const 2))))
      (local.set $b (i32.add (local.get $b) (i32.const 4)))
      (local.set $out (i32.add (local.get $out) (i32.const 4)))
      (local.set $rows (i32.sub (local.get $rows) (i32.const 1)))
      (br_if $next (local.get $rows))))
  ;; out += v / by that way
  (func (export "addShare") (param $v i32) (param $out i32) (param $len i32) (param $by f64) (local $q i32) (local $o i32) (local $s v128)
    (local.set $s (f64x2.splat (local.get $by)))
    (loop $a
      (local.set $o (i32.add (local.get $out) (local.get $q)))
      (v128.store64_lane 0 (local.get $o) (f32x4.demote_f64x2_zero (f64x2.add (f64x2.promote_low_f32x4 (v128.load64_zero (local.get $o)))
        (f64x2.div (f64x2.promote_low_f32x4 (v128.load64_zero (i32.add (local.get $v) (local.get $q)))) (local.get $s)))))
      (local.set $q (i32.add (local.get $q) (i32.const 8)))
      (br_if $a (i32.lt_u (local.get $q) (local.get $len)))))
  (func (export "strongest") (param $v i32) (param $top i32) (param $len i32) (local $q i32)
    (loop $a
      (v128.store (i32.add (local.get $top) (local.get $q)) (f32x4.max (v128.load (i32.add (local.get $top) (local.get $q))) (v128.load (i32.add (local.get $v) (local.get $q)))))
      (local.set $q (i32.add (local.get $q) (i32.const 16)))
      (br_if $a (i32.lt_u (local.get $q) (local.get $len)))))
  ;; the numbers of a card, clamped, each of them for every network
  (func (export "deal") (param $x i32) (param $n i32) (param $lo i32) (param $hi i32) (param $lanes i32) (param $out i32)
    (local $s v128) (local $l i32)
    (loop $next
      (local.set $s (f32x4.splat (f32.min (f32.max (f32.load (local.get $x)) (f32.load (local.get $lo))) (f32.load (local.get $hi)))))
      (local.set $l (i32.const 0))
      (loop $lane
        (v128.store (local.get $out) (local.get $s))
        (local.set $out (i32.add (local.get $out) (i32.const 16)))
        (local.set $l (i32.add (local.get $l) (i32.const 16)))
        (br_if $lane (i32.lt_u (local.get $l) (local.get $lanes))))
      (local.set $x (i32.add (local.get $x) (i32.const 4)))
      (local.set $lo (i32.add (local.get $lo) (i32.const 4)))
      (local.set $hi (i32.add (local.get $hi) (i32.const 4)))
      (local.set $n (i32.sub (local.get $n) (i32.const 1)))
      (br_if $next (local.get $n))))
  ;; for every network: how many of its numbers differ (whole numbers, at out)
  (func (export "differ") (param $a i32) (param $b i32) (param $len i32) (param $lanes i32) (param $out i32)
    (local $l i32) (local $q i32) (local $c v128)
    (loop $four
      (local.set $c (v128.const i32x4 0 0 0 0))
      (local.set $q (local.get $l))
      (loop $next
        (local.set $c (i32x4.sub (local.get $c) (f32x4.ne (v128.load (i32.add (local.get $a) (local.get $q))) (v128.load (i32.add (local.get $b) (local.get $q))))))
        (local.set $q (i32.add (local.get $q) (local.get $lanes)))
        (br_if $next (i32.lt_u (local.get $q) (local.get $len))))
      (v128.store (i32.add (local.get $out) (local.get $l)) (local.get $c))
      (local.set $l (i32.add (local.get $l) (i32.const 16)))
      (br_if $four (i32.lt_u (local.get $l) (local.get $lanes))))))
