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
      (br_if $l (i32.lt_u (local.get $q) (local.get $len))))))
