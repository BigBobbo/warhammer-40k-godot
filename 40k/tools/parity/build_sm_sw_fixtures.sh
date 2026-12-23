#!/usr/bin/env bash
# Parity batch (session R1): build the 8 Space Marines / Space Wolves PREDEPLOY
# fixtures of batch-matrix.json rows g25-g45 into 40k/tools/parity/fixtures/.
#
# Every army comes from a shipped list through the real loader
# (tests/make_2000pt_fixture.gd --predeploy: ArmyListManager.load_army_list +
# apply_army_to_game_state, board / zones / objectives refreshed from the
# shell, every model UNDEPLOYED with position null):
#   SM  fixtures/armies/sm11e_gladius_2000.json  (make_sm_army_list.py; copied
#       into user://armies/, where load_army_list falls back to)
#   SW  40k/armies/sw11e_gw_import_2000.json      (GW app import, 2000 pts)
#   Orks 40k/armies/recon_stomps.json, Custodes 40k/armies/custodes_lions.json
#       (the current lists; the older bench armies inside asym_2000_predeploy are
#       no longer reproducible from them, see make_2000pt_fixture.gd --base)
# Mirrors use --mirror (P2 units get the _P2 id suffix).
#
# The saves carry a wall-clock created_at and a random game_id, so a rebuild is
# not byte-identical; the committed .w40ksave files are the inputs of record
# (their sha256 is in every bundle's bench record).
#
# Usage: bash 40k/tools/parity/build_sm_sw_fixtures.sh
set -eu
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJ="$(cd "$HERE/../.." && pwd)"
export PATH="$HOME/bin:$PATH"
USERDIR="$HOME/.local/share/godot/app_userdata/40k"
case "$(uname -s)" in Darwin) USERDIR="$HOME/Library/Application Support/Godot/app_userdata/40k" ;; esac
mkdir -p "$USERDIR/saves" "$USERDIR/armies"
python3 "$HERE/make_sm_army_list.py" --check
cp "$HERE/fixtures/armies/sm11e_gladius_2000.json" "$USERDIR/armies/"
# the shell save make_2000pt_fixture.gd loads from user://saves/
cp "$PROJ/tests/saves/mirror_custodes_postdeploy.w40ksave" "$USERDIR/saves/"

SM=sm11e_gladius_2000; SW=sw11e_gw_import_2000
build() {
  local out="$1"; shift
  ( cd "$PROJ" && godot --headless --path . -s tests/make_2000pt_fixture.gd -- "$@" --predeploy --out="$out" ) \
    > "$USERDIR/saves/$out.build.log" 2>&1
  grep -E "\[fixture\]   P[12]:|FAIL" "$USERDIR/saves/$out.build.log"
  cp "$USERDIR/saves/$out.w40ksave" "$USERDIR/saves/$out.meta" "$HERE/fixtures/"
}
build sm_sw_2000_predeploy        --p1=$SM --p2=$SW
build sw_sm_2000_predeploy        --p1=$SW --p2=$SM
build sm_orks_2000_predeploy      --p1=$SM --p2=recon_stomps
build sw_custodes_2000_predeploy  --p1=$SW --p2=custodes_lions
build orks_sw_2000_predeploy      --p1=recon_stomps --p2=$SW
build custodes_sm_2000_predeploy  --p1=custodes_lions --p2=$SM
build mirror_sm_2000_predeploy    --mirror=$SM
build mirror_sw_2000_predeploy    --mirror=$SW

# g46-g49 (Sweeping Advance oracle): the Custodes list with the Shield-Captain on Dawneagle Jetbike.
build custodes_gott_orks_2000_predeploy --p1=adeptus_custodes --p2=recon_stomps
build custodes_gott_sw_2000_predeploy   --p1=adeptus_custodes --p2=$SW

# g70-g73 (Y5 coverage): Orks Blitz Brigade with three Battlewagons (Firing Deck 11, 40k/armies/
# battlewagons.json) vs Custodes, and their FORMATIONS-start variants (meta.phase 0, no
# formations / roll-off declared yet: make_formations_fixture.py), so the recording plays
# FORMATIONS (leader attachments, transport embarkations, reserves) and ROLL_OFF.
build orks_bw_custodes_2000_predeploy --p1=battlewagons --p2=custodes_lions
build custodes_orks_bw_2000_predeploy --p1=custodes_lions --p2=battlewagons
python3 "$HERE/make_formations_fixture.py" orks_bw_custodes_2000_predeploy orks_bw_custodes_2000_preformations
python3 "$HERE/make_formations_fixture.py" custodes_orks_bw_2000_predeploy custodes_orks_bw_2000_preformations

# g79, g80 (AI1: PURGATION SWEEP, a Null Maiden Vigil stratagem on a WITCHSEEKER SQUAD's [TORRENT] shot).
python3 "$HERE/make_custodes_nmv_army_list.py"
cp "$HERE/fixtures/armies/custodes_nmv_2000.json" "$USERDIR/armies/"
build custodes_nmv_orks_2000_predeploy --p1=custodes_nmv_2000 --p2=recon_stomps
build orks_custodes_nmv_2000_predeploy --p1=recon_stomps --p2=custodes_nmv_2000

# g101-g126 (rule coverage): one Orks / Custodes list per never-played detachment, paired.
python3 "$HERE/make_detachment_lists.py" > "$USERDIR/saves/cov_pairs.txt"
cp "$HERE"/fixtures/armies/cov_*.json "$USERDIR/armies/"
python3 "$HERE/make_detachment_lists.py" --swapped >> "$USERDIR/saves/cov_pairs.txt"   # g127-g152: seats swapped
while read -r fx p1 p2; do build "$fx" --p1="$p1" --p2="$p2"; done < "$USERDIR/saves/cov_pairs.txt"
# g153+ (rule coverage round 4): pairs aimed at the stratagems no recording fired yet, both seat orders.
python3 "$HERE/make_detachment_lists.py" --round4 > "$USERDIR/saves/cov4_pairs.txt"
cp "$HERE"/fixtures/armies/cov_*.json "$USERDIR/armies/"
while read -r fx p1 p2; do build "$fx" --p1="$p1" --p2="$p2"; done < "$USERDIR/saves/cov4_pairs.txt"
# g189+ (rule coverage round 5): lists built for the unfired stratagems' conditions, started at FORMATIONS.
python3 "$HERE/make_detachment_lists.py" --round5 > "$USERDIR/saves/cov5_pairs.txt"
cp "$HERE"/fixtures/armies/cov5_*.json "$USERDIR/armies/"
while read -r fx p1 p2; do
  build "${fx}_predeploy" --p1="$p1" --p2="$p2"
  python3 "$HERE/make_formations_fixture.py" "${fx}_predeploy" "${fx}_preformations"
done < "$USERDIR/saves/cov5_pairs.txt"
echo "fixtures written to $HERE/fixtures/"
