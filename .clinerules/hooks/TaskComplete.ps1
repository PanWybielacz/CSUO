# TaskComplete Hook - Auto-kompilacja danger_zone.sp
try {
    $rawInput = [Console]::In.ReadToEnd()
    if ($rawInput) {
        $null = $rawInput | ConvertFrom-Json
    }
} catch {
    Write-Error "[TaskComplete] Invalid JSON input: $($_.Exception.Message)"
}

$compileOutput = ""
$hasError = $false
$spPath = "D:\Programy\Steam\steamapps\common\csgo legacy\csgo\addons\sourcemod\scripting"
$fileName = "danger_zone.sp"

# Sprawdź, czy plik istnieje
if (Test-Path "$spPath\$fileName") {
    # Uruchom kompilator i przechwyć output
    $compileOutput = & "$spPath\spcomp.exe" "$spPath\$fileName" 2>&1 | Out-String
    
    if ($LASTEXITCODE -ne 0) {
        $hasError = $true
        $compileOutput = "BŁĄD KOMPILACJI:`n$compileOutput"
    } else {
        # Skopiuj .smx do plugins
        Copy-Item "$spPath\danger_zone.smx" "$spPath\..\plugins\danger_zone.smx" -Force
        $compileOutput = "KOMPILACJA SUKCES! Plik .smx zaktualizowany.`nWynik: $compileOutput"
    }
} else {
    $compileOutput = "Plik $fileName nie istnieje. Pomijam kompilację."
}

@{
    cancel = $false
    contextModification = $compileOutput
    errorMessage = if ($hasError) { "Kompilacja nieudana - sprawdź contextModification." } else { "" }
} | ConvertTo-Json -Compress