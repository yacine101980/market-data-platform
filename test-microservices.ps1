$ErrorActionPreference = 'Continue'
$checks = @(
  @{ Label = 'Commandes'; Url = 'http://localhost:3101/health' },
  @{ Label = 'Commandes - clients'; Url = 'http://localhost:3101/customers' },
  @{ Label = 'Stock'; Url = 'http://localhost:3102/health' },
  @{ Label = 'Stock - entrepots'; Url = 'http://localhost:3102/warehouses' },
  @{ Label = 'Paiements'; Url = 'http://localhost:3103/health' },
  @{ Label = 'Paiements - total'; Url = 'http://localhost:3103/summary' },
  @{ Label = 'Auth'; Url = 'http://localhost:3104/health' },
  @{ Label = 'Auth - roles'; Url = 'http://localhost:3104/roles' }
)
foreach ($test in $checks) {
    try {
        $result = Invoke-RestMethod -Uri $test.Url -TimeoutSec 6
        Write-Host ('OK   {0} : {1}' -f $test.Label, $test.Url) -ForegroundColor Green
    }
    catch {
        Write-Host ('ERREUR {0} : {1}' -f $test.Label, $_.Exception.Message) -ForegroundColor Red
    }
}
