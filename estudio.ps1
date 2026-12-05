# Run the Studio checkout against the library of the local SLT_LSA installation.
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$installed = Test-Path -LiteralPath (Join-Path $project 'training_tools/train_lsa_char_transformer.py')
if (!$installed) { $project = $PSScriptRoot }
$index = 0
while ($index -lt $args.Count) {
    if ($args[$index] -in @('--output','--model')) { $index += 2; continue }
    if ($args[$index] -match '^--(output|model)=') { $index++; continue }
    break
}
$modelCommand = $index -lt $args.Count -and $args[$index] -in @('train', 'predict')
$environment = if ($modelCommand) { '.venv-gpu' } else { '.venv-mp-local' }
$python = Join-Path $project "$environment/Scripts/python.exe"
if (!(Test-Path -LiteralPath $python)) { $python = 'python' }
$studioArgs = @($args)
if (!$studioArgs.Count) { $studioArgs = @('--help') }
$library = Join-Path $project 'data/lsa_tensor_studio'
# The embedded research interpreter can omit cwd from sys.path. Import the
# selected checkout explicitly so a historical copy cannot shadow this one.
$entry = "import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module('visualization_tools.lsa_tensor_studio',run_name='__main__')"
& $python -B -c $entry $PSScriptRoot --output $library @studioArgs
exit $LASTEXITCODE
