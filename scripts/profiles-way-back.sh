#!/bin/bash
# The way back to the profiles from before an update (docs/RELEASE.md, "The way back to the version before").
#   profiles-way-back.sh back <Barkdown data folder> <copy>    the profiles become what the copy holds
#   profiles-way-back.sh undo <Barkdown data folder> <aside>   and this puts back what was there, from the folder `back` named
# A library belongs to the folder it was made in: Barkdown refuses one that is put in as a new folder. So the content
# is replaced inside the folder that is there. Before that, both ways, everything in it is copied aside and the copy is
# checked. Nothing is removed but what is safe in that checked copy, so a wrong step can be undone too. macOS only.
# Was `back` cut off and run again? Give `undo` the FIRST folder it named: the later one holds a mix of old and new.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
stop() { echo "Stopped: $*" >&2; exit 1; }
[ $# = 3 ] || { sed -n '2,8p' "$0"; exit 2; }
case $1 in back | undo) ;; *) stop "say back or undo" ;; esac
what=$1; data=$2/profile-data; from=$3
[ -f "$data/registry.json" ] && [ ! -L "$data" ] || stop "there are no profiles in $2"
[ -f "$from/registry.json" ] && [ ! -L "$from" ] || stop "$from is not a copy of the profiles"
[ "$(cd "$data" && pwd -P)" != "$(cd "$from" && pwd -P)" ] || stop "that is the folder in use"
closed() { # nothing uses the profiles now
  if pgrep -x Barkdown > /dev/null; then stop "Barkdown is open. Quit it and wait until it has closed."; fi
  local file; while IFS= read -r file; do
    if kill -0 "$(head -1 "$file")" 2> /dev/null; then stop "a database is still running. Open Barkdown, quit it and try again."; fi
  done < <(find "$data" -name postmaster.pid)
}
closed
same() { diff -rq --no-dereference "$1" "$2" > /dev/null; }
# A profile made after the copy keeps its folder: Barkdown knows a library by the folder it was made in, and `undo`
# needs that one. The older version does not list it.
later() { # the profiles that are here and not in $1
  local folder; for folder in "$data"/profiles/*/; do folder=$(basename "$folder"); [ ! -d "$data/profiles/$folder" ] || [ -e "$1/profiles/$folder" ] || echo "$folder"; done
}
replace() { # the profiles become what $1 holds, and are checked: only such a later profile may be extra
  local keep=() name expected='' found code=0
  while IFS= read -r name; do [ -z "$name" ] || { keep+=(--exclude="/profiles/$name"); expected+="Only in $data/profiles: $name"$'\n'; }; done < <(later "$1")
  # Contents are compared: a changed file can have the same size and time. Folder times are left alone: an earlier one
  # moves the day the folder was made, which is part of how Barkdown knows it.
  rsync -aO --checksum --delete ${keep[@]+"${keep[@]}"} "$1/" "$data/" || return 1
  found=$(LC_ALL=C diff -rq --no-dereference "$1" "$data") || code=$?
  [ $code -le 1 ] && [ "$(sort <<< "$found")" = "$(sort <<< "${expected%$'\n'}")" ]
}
aside="$2/profile-data before $([ "$what" = back ] && echo "the way back" || echo undo) $(date +%Y-%m-%d\ %H%M%S)"
[ ! -e "$aside" ] || stop "$aside is already there"
cp -cRp "$data" "$aside" 2> /dev/null || { [ ! -e "$aside" ] || mv "$aside" "$aside.incomplete"; ditto "$data" "$aside"; }
same "$data" "$aside" || stop "the copy of what is there now is not complete. Nothing was changed."
echo "Everything that was there is copied and checked: $aside"
closed # again: copying takes a while, and it may have been opened
if ! replace "$from"; then replace "$aside" || stop "the profiles are not complete. Everything is in: $aside"; stop "the copy could not be put in place. The profiles are as they were."; fi
echo "The profiles are what that folder holds."
[ "$what" = undo ] || echo "To undo this, use the folder above. If back was cut off and run again, use the FIRST folder it named: the later one holds a mix."
